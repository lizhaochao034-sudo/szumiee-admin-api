"""在 Linux/WSL 中测量作业附件解析和逐文件写入的进程内并发内存开销。

从仓库根目录运行 .venv/bin/python scripts/measure_assignment_upload_memory.py。
如需对比旧实现，提前将 app/learning/assignment/router.py 复制到临时路径，
在独立进程中添加 --legacy-source /path/to/copy.py 加载受信任的副本。
脚本从命令行读取并发数与单文件大小，并将测量结果以 JSON 写入标准输出。

每个模拟请求包含一份 PDF 和 MAX_ATTACHMENTS 份附件。ASGI 接收端按
最多 64 KiB 逐块提交请求体。解析完成后和首条 INSERT 处设置并发屏障，
连接替身只校验写入参数，不保留或复制文件字节。Starlette 会把超过默认
1 MiB 的文件转入临时文件，小文件可以留在内存中。

指标覆盖 Python 分配和 Linux 进程 RSS。网络服务器、鉴权、连接池、
SQLAlchemy/psycopg 执行、PostgreSQL、文件系统页缓存和磁盘占用均不纳入
测量。生产 RSS 和并发上限需另行测量。导入本模块会将仓库根目录加入
sys.path 的开头。
"""

import argparse
import asyncio
from contextlib import asynccontextmanager
import importlib.util
import json
from pathlib import Path
import resource
import sys
import threading
import tracemalloc

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.learning.assignment import router as assignments
from app.learning.assignment.uploads import MAX_ATTACHMENTS, MAX_FILE_BYTES

MIB = 1024 * 1024
CHUNK = b'x' * (64 * 1024)
BOUNDARY = b'zg-assignment-memory'
PDF_MAGIC = b'%PDF-'


def multipart(file_bytes):
    """逐块生成含一份 PDF 和最大数量附件的 multipart 请求体。

    Args:
        file_bytes: 每份文件的总字节数，PDF 大小包含标记前缀。

    Yields:
        字节块，依次包含表单字段、文件头、文件内容及分隔符。每个块最多
        64 KiB，生成过程不会拼装完整请求体。
    """
    boundary = b'--' + BOUNDARY + b'\r\n'
    yield boundary + b'Content-Disposition: form-data; name="name"\r\n\r\nmemory test\r\n'
    files = [('requirement_pdf', 'requirements.pdf', PDF_MAGIC)]
    files.extend(('attachments', f'{i}.txt', b'') for i in range(MAX_ATTACHMENTS))
    for field, filename, prefix in files:
        yield boundary + f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n\r\n'.encode()
        if prefix:
            yield prefix
        full, rest = divmod(file_bytes - len(prefix), len(CHUNK))
        for _ in range(full):
            yield CHUNK
        if rest:
            yield CHUNK[:rest]
        yield b'\r\n'
    yield b'--' + BOUNDARY + b'--\r\n'


def make_request(file_bytes):
    """构造供上传解析器读取的模拟 Starlette 请求。

    Args:
        file_bytes: 请求内每份文件的字节数。

    Returns:
        配有 multipart 请求头和模拟 ASGI 接收回调的 Request 对象。
        请求体在调用接收回调时逐块生成。
    """
    chunks = multipart(file_bytes)

    async def receive():
        """从闭包中的请求体迭代器取出下一块并让出事件循环。

        Returns:
            ASGI http.request 消息字典。迭代器耗尽时，body 为空且
            more_body 为 False。
        """
        chunk = next(chunks, b'')
        await asyncio.sleep(0)
        return {'type': 'http.request', 'body': chunk, 'more_body': bool(chunk)}

    return Request({'type': 'http', 'headers': [
        (b'content-type', b'multipart/form-data; boundary=' + BOUNDARY),
    ]}, receive)


def current_rss():
    """读取 Linux 当前进程的常驻内存大小。

    读取 /proc/self/statm 的常驻页数，并乘以系统页大小。

    Returns:
        当前 RSS，单位为字节。
    """
    rss_pages = int(Path('/proc/self/statm').read_text().split()[1])
    return rss_pages * resource.getpagesize()


def mib(value):
    """将字节数转换为 MiB 并四舍五入到两位小数。

    Args:
        value: 字节数，可为负值，例如 RSS 的差量。

    Returns:
        换算后的 MiB 数值。
    """
    return round(value / MIB, 2)


class InsertSink:
    """校验文件写入参数并同步首条写入的数据库连接替身。"""
    def __init__(self, file_bytes, barrier):
        """初始化文件校验器并将已接收文件数置零。

        Args:
            file_bytes: 每份写入文件的预期字节数。
            barrier: 供多个工作线程在首次写入时会合的屏障。

        Returns:
            None。保存校验参数并初始化实例计数。
        """
        self.file_bytes = file_bytes
        self.barrier = barrier
        self.count = 0

    def execute(self, statement, params):
        """检查写入参数中的文件字节并更新计数。

        首次通过校验时在屏障处等待其他线程。本方法不执行 SQL，也不保留文件字节。

        Args:
            statement: 写入函数传入的 SQL 语句，替身不使用此参数。
            params: SQL 参数字典，其中 payload 为待写入的文件字节。

        Returns:
            None。通过校验与屏障等待后将实例计数加一。

        Raises:
            RuntimeError: payload 的类型、长度或首尾字节不符合预期。
            threading.BrokenBarrierError: 首次写入等待的屏障已损坏或超时。
        """
        payload = params['payload']
        expected = b'x' if self.count else PDF_MAGIC
        if (not isinstance(payload, bytes) or len(payload) != self.file_bytes
                or not payload.startswith(expected) or not payload.endswith(b'x')):
            raise RuntimeError('INSERT did not receive the expected file bytes')
        if self.count == 0:
            self.barrier.wait()
        self.count += 1


def load_legacy(path):
    """执行受信任的旧版源码并适配其上传实现。

    将加载出的模块注册到 sys.modules，再执行模块代码。

    Args:
        path: 旧版 assignments.py 的受信任本地副本路径。

    Returns:
        三元组，依次包含适配后的异步解析上下文管理器工厂、旧版
        store_file 函数和 run_in_threadpool 写入调度函数。
    """
    # 旧文件是受信任的本地源码，按原实现加载 parser 和 store_file。
    spec = importlib.util.spec_from_file_location('_legacy_assignment', path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)

    @asynccontextmanager
    async def legacy_parse(request, *, creating):
        """将旧版上传解析协程包装为异步上下文管理器。

        Args:
            request: 要解析的 Starlette 请求。
            creating: 将请求视为创建操作的标志，原样传入旧版解析器。

        Yields:
            旧版解析器返回的表单和文件数据。包装器未添加退出清理步骤。
        """
        yield await module.parse_upload(request, creating=creating)

    return legacy_parse, module.store_file, run_in_threadpool


async def measure(args, parse, store, run_write):
    """并发解析模拟上传请求并测量逐文件写入时的内存。

    启停进程级 tracemalloc，在解析屏障和首条写入屏障处采样。同步写入使用
    连接替身校验参数，避免实际数据库操作。

    Args:
        args: 包含 concurrency、file_bytes 和 legacy_source 的参数对象。
        parse: 接收请求和 creating 标志的异步解析上下文管理器工厂。
        store: 将单份文件交给连接替身的同步写入函数。
        run_write: 接收同步写入函数及解析数据的可等待调度函数。

    Returns:
        包含实现版本、请求配置、基线 RSS、进程峰值 RSS、Python 分配峰值
        和各阶段采样的字典。内存指标以 MiB 表示。
    """
    rss_before = current_rss()
    tracemalloc.start()
    samples = {}

    def sample(stage):
        """采集当前 Python 分配量及相对于基线的 RSS 差值。

        Args:
            stage: 用作闭包中采样字典键名的阶段名称。

        Returns:
            None。将该阶段的 MiB 指标写入采样字典。
        """
        allocated, _ = tracemalloc.get_traced_memory()
        samples[stage] = {'python_mib': mib(allocated), 'rss_delta_mib': mib(current_rss() - rss_before)}

    parsed = asyncio.Barrier(args.concurrency)
    first_insert = threading.Barrier(args.concurrency, action=lambda: sample('first_insert'), timeout=60)

    def insert(data):
        """按要求 PDF 在前、附件在后的顺序模拟逐文件写入。

        Args:
            data: 解析出的上传数据，包含 requirement 和 attachments。

        Returns:
            None。将文件交给连接替身校验，并在首条写入处参与线程同步。

        Raises:
            RuntimeError: 替身收到的文件字节或总文件数不符合预期。
        """
        sink = InsertSink(args.file_bytes, first_insert)
        store(sink, 'benchmark', 'requirement', data.requirement)
        for upload in data.attachments:
            store(sink, 'benchmark', 'attachment', upload)
        if sink.count != MAX_ATTACHMENTS + 1:
            raise RuntimeError('Unexpected attachment count')

    async def upload():
        """执行一个模拟上传任务并与其他任务同步。

        使用闭包中的文件大小和解析器，等所有请求完成解析后再交给写入
        调度函数。指定的屏障参与者会记录解析后采样。

        Returns:
            None。参与并发屏障，并等待工作线程完成模拟写入。
        """
        async with parse(make_request(args.file_bytes), creating=True) as data:
            if await parsed.wait() == args.concurrency - 1:
                sample('after_parse')
            # AnyIO 的工作线程执行与生产路由相同的同步参数绑定路径。
            await run_write(insert, data)

    try:
        async with asyncio.timeout(120), asyncio.TaskGroup() as group:
            for _ in range(args.concurrency):
                group.create_task(upload())
        _, peak = tracemalloc.get_traced_memory()
        return {
            'implementation': 'legacy' if args.legacy_source else 'current',
            'concurrency': args.concurrency,
            'files_per_request': MAX_ATTACHMENTS + 1,
            'file_bytes': args.file_bytes,
            'receive_chunk_max_bytes': len(CHUNK),
            'rss_before_mib': mib(rss_before),
            'process_peak_rss_mib': mib(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024),
            'python_peak_mib': mib(peak),
            **samples,
        }
    finally:
        tracemalloc.stop()


def main():
    """读取基准测试参数并将测量结果打印为 JSON。

    从命令行读取并发数、每个文件的字节数和可选旧源码路径。校验范围
    后选择上传实现，启动事件循环完成测量并向标准输出写入结果。

    Returns:
        None。

    Raises:
        SystemExit: 请求帮助或命令行参数无效时退出。
    """
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--concurrency', type=int, default=4)
    parser.add_argument('--file-bytes', type=int, default=MAX_FILE_BYTES)
    parser.add_argument('--legacy-source', type=Path, help='重构前 assignments.py 的受信任副本')
    args = parser.parse_args()
    if not 1 <= args.concurrency <= 32:
        parser.error('--concurrency 必须在 1 到 32 之间')
    if not len(PDF_MAGIC) < args.file_bytes <= MAX_FILE_BYTES:
        parser.error('--file-bytes 必须大于 PDF 标记长度且不超过单文件上限')
    if args.legacy_source:
        functions = load_legacy(args.legacy_source)
    else:
        functions = (assignments.parse_upload, assignments.store_file, assignments.run_file_write)
    print(json.dumps(asyncio.run(measure(args, *functions)), indent=2))


if __name__ == '__main__':
    main()
