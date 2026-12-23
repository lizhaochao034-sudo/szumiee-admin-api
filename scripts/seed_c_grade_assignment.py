"""通过需要登录的 FastAPI 接口创建 C 语言成绩统计器作业草稿。

在 API 仓库根目录使用常规应用配置和 httpx 依赖，可运行
uv run --with httpx python -m scripts.seed_c_grade_assignment --help
查看参数。执行前需准备作业要求 PDF，并提供超级管理员凭据、允许的
Origin 和预期数据库目标。匹配的草稿已存在时会校验并复用，否则在允许
写入时创建草稿。命令将结果与作业标识输出到标准输出。
"""
from argparse import ArgumentParser
from getpass import getpass
from os import environ
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from app.learning.dependencies import learning_engine
from app.main import app


COURSE_ID = 'bbda53ad-bc26-4450-86ac-5f4103f6f5fb'
COURSE_PATH = f'/api/auth/learning/courses/{COURSE_ID}'
ASSIGNMENTS = COURSE_PATH + '/assignments'
NAME = 'C 语言综合大作业｜命令行成绩统计器'
DESCRIPTION = '编写 C 语言命令行程序，校验人数和成绩，输出平均分、最低分、最高分及及格率。'
PDF = Path(__file__).resolve().parents[1] / 'output/pdf/c-grade-statistics-requirements.pdf'
PDF_NAME = '命令行成绩统计器-作业要求.pdf'
# Same key for every instance of this seed. The transaction only holds the lock and reads rows.
LOCK_ID = 0x5A47434153534731


def checked_url(settings, expected_host: str, expected_port: int, expected_database: str) -> str:
    """校验学习数据库 URL 指向预期的单一连接目标。

    读取 PGPORT、PGHOSTADDR 和 PGSERVICE 以检查环境覆盖，本函数不建立连接。

    Args:
        settings: 提供 learning_database_url 的应用配置对象。
        expected_host: 预期主机名或 Unix socket 目录。
        expected_port: 预期端口，省略 URL 端口时按 5432 校验。
        expected_database: 预期数据库名称。

    Returns:
        通过校验的原始连接 URL，可能包含凭据。

    Raises:
        ValueError: URL 未配置、包含不支持或歧义的连接选项、检测到受限的
            环境变量覆盖，或连接目标与预期不符。
    """
    if settings.learning_database_url is None:
        raise ValueError('未配置 LEARNING_DATABASE_URL。')
    raw = settings.learning_database_url.get_secret_value()
    url = make_url(raw)
    if set(url.query) - {'host', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey'}:
        raise ValueError('数据库 URL 包含未支持的查询参数。')
    if url.host and 'host' in url.query:
        raise ValueError('数据库 URL 重复指定主机。')
    host = url.query.get('host', url.host)
    if not isinstance(host, str) or ',' in host:
        raise ValueError('数据库 URL 必须指定单一主机或 Unix socket 目录。')
    port = url.port or 5432
    if url.port is None and environ.get('PGPORT', '5432') != '5432':
        raise ValueError('检测到 PGPORT，请在 URL 中显式指定端口。')
    if environ.get('PGHOSTADDR') or environ.get('PGSERVICE'):
        raise ValueError('请清除可能覆盖连接目标的 PGHOSTADDR 和 PGSERVICE。')
    if (host, port, url.database) != (expected_host, expected_port, expected_database):
        raise ValueError('学习数据库主机、端口或库名与预期不符。')
    return raw


def require_status(response, expected):
    """确认 HTTP 响应使用预期的状态码。

    Args:
        response: 包含状态码及原始请求信息的 HTTP 响应。
        expected: 预期的 HTTP 状态码。

    Returns:
        状态码匹配时返回原始响应对象。

    Raises:
        ValueError: 状态码不匹配，错误消息包含请求方法和路径。
    """
    if response.status_code != expected:
        raise ValueError(f'{response.request.method} {response.request.url.path} 返回 HTTP {response.status_code}，预期 {expected}。')
    return response


def verify_assignment(client, connection, item, payload):
    """核对作业信息、PDF 下载内容及数据库中的草稿状态。

    Args:
        client: 已登录的进程内 FastAPI 测试客户端。
        connection: 用于查询作业状态的 SQLAlchemy 连接。
        item: 作业接口返回的字典，包含作业标识、课程和文件元数据。
        payload: 本地作业要求 PDF 的原始字节。

    Returns:
        None。校验过程中发出 PDF 下载请求并查询数据库，不修改作业。

    Raises:
        ValueError: 作业或文件元数据不匹配、下载失败或字节不同，或数据库
            中没有匹配的草稿状态。
        SQLAlchemyError: 查询作业状态失败。
    """
    file = item.get('requirement_pdf')
    if item['course_id'] != COURSE_ID or item['name'] != NAME or item['description'] != DESCRIPTION:
        raise ValueError('已有同名作业内容不匹配，已停止。')
    if not file or item['attachments'] or file['original_name'] != PDF_NAME or file['size_bytes'] != len(payload):
        raise ValueError('同名作业的文件信息不匹配，已停止。')
    download = f"{ASSIGNMENTS}/{item['assignment_id']}/files/{file['file_id']}/download"
    if file['download_url'] != download or require_status(client.get(download), 200).content != payload:
        raise ValueError('作业要求 PDF 下载内容不匹配。')
    status = connection.execute(text('''
        SELECT status FROM zg.assignment WHERE assignment_id = :id AND course_id = :course
    '''), {'id': item['assignment_id'], 'course': COURSE_ID}).scalar_one_or_none()
    if status != 'draft':
        raise ValueError('同名作业不是草稿，已停止。')


def seed(account: str, password: str, origin: str, expected_host: str,
         expected_port: int, expected_database: str) -> tuple[str, str]:
    """校验并复用匹配的作业草稿，或经接口创建草稿。

    读取本地 PDF，并用只读事务获取 PostgreSQL 事务级咨询锁，以避免多个
    脚本实例同时执行。通过进程内客户端登录和核对课程。需要创建时，写入
    由应用接口完成，随后校验草稿及其 PDF。

    Args:
        account: 超级管理员账号。
        password: 超级管理员密码。
        origin: 应用允许的 Origin 请求头值。
        expected_host: 预期学习数据库主机或 Unix socket 目录。
        expected_port: 预期学习数据库端口。
        expected_database: 预期学习数据库名称。

    Returns:
        二元组 (state, assignment_id)。state 为 'exists' 或 'created'。

    Raises:
        OSError: 读取本地 PDF 失败。
        SQLAlchemyError: 学习数据库操作失败。
        ValueError: 目标数据库、PDF、登录或权限、课程、接口响应或草稿校验
            失败，或另一个脚本实例已持有锁。
    """
    settings = app.state.settings  # This exact instance serves the in-process HTTP requests.
    raw = checked_url(settings, expected_host, expected_port, expected_database)
    payload = PDF.read_bytes()
    if not payload.startswith(b'%PDF-') or len(payload) > 10 * 1024 * 1024:
        raise ValueError('作业要求文件不是有效大小的 PDF。')

    with learning_engine(raw).begin() as connection:
        connection.execute(text('SET TRANSACTION READ ONLY'))
        connection.execute(text("SET LOCAL statement_timeout = '5s'"))
        database = connection.execute(text('SELECT current_database()')).scalar_one()
        if database != expected_database:
            raise ValueError('连接后的学习数据库名称与预期不符。')
        locked = connection.execute(text('SELECT pg_try_advisory_xact_lock(:key)'), {'key': LOCK_ID}).scalar_one()
        if not locked:
            raise ValueError('另一个作业 seed 正在执行，请稍后重试。')

        # HTTPS keeps Secure cookies enabled without opening a network listener.
        with TestClient(app, base_url='https://assignment-seed.local', headers={'Origin': origin}) as client:
            identity = require_status(client.post('/api/auth/login', json={'account': account, 'password': password}), 200).json()
            if identity.get('role') != 'super_admin':
                raise ValueError('需要超级管理员身份。')
            course = require_status(client.get(COURSE_PATH), 200).json()
            if course.get('course_id') != COURSE_ID or course.get('name', '').replace(' ', '') not in {'C语言', 'C'}:
                raise ValueError('目标课程与预期的 C 语言课程不符。')
            result = require_status(client.get(ASSIGNMENTS), 200).json()
            matches = [item for item in result['items'] if item['name'] == NAME]
            if len(matches) > 1:
                raise ValueError('发现多条同名作业，已停止。')
            if matches:
                verify_assignment(client, connection, matches[0], payload)
                return 'exists', matches[0]['assignment_id']
            if not result['can_write']:
                raise ValueError('当前未启用大作业写入。')
            created = require_status(client.post(ASSIGNMENTS, data={'name': NAME, 'description': DESCRIPTION},
                                                 files={'requirement_pdf': (PDF_NAME, payload, 'application/pdf')}), 201).json()
            verify_assignment(client, connection, created, payload)
            return 'created', created['assignment_id']


def main():
    """解析命令行参数并执行草稿创建或复用。

    要求提供 --apply、预期数据库目标、管理员账号和允许的来源。优先从
    ASSIGNMENT_SEED_PASSWORD 读取密码，否则在终端提示输入。成功时将
    草稿标识和状态打印到标准输出。

    Returns:
        None。

    Raises:
        SystemExit: 请求帮助、命令行用法错误，或捕获到数据库、文件或
            校验错误时退出。
    """
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', required=True, help='确认执行草稿创建')
    parser.add_argument('--expect-host', required=True, help='预期学习库主机或 Unix socket 目录')
    parser.add_argument('--expect-port', required=True, type=int, help='预期学习库端口')
    parser.add_argument('--expect-database', required=True, help='预期学习库名称')
    parser.add_argument('--account', required=True, help='超级管理员账号，密码通过提示或 ASSIGNMENT_SEED_PASSWORD 提供')
    parser.add_argument('--origin', required=True, help='AUTH_ORIGINS 中允许的来源')
    args = parser.parse_args()
    try:
        password = environ.get('ASSIGNMENT_SEED_PASSWORD') or getpass('超级管理员密码（输入显示 *）：', echo_char='*')
        state, assignment_id = seed(args.account, password, args.origin, args.expect_host,
                                    args.expect_port, args.expect_database)
    except SQLAlchemyError:
        parser.exit(1, '学习数据库操作失败。\n')
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
    print(f'{state} assignment_id={assignment_id} course_id={COURSE_ID} status=draft')


if __name__ == '__main__':
    main()
