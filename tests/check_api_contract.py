"""将完整 OpenAPI 文档和 FastAPI 路径注册顺序与 JSON 基线比较。

直接运行时向标准错误输出差异，并以非零退出码报告不一致。
"""

from difflib import unified_diff
import json
from pathlib import Path
import sys

from fastapi.routing import APIRoute, iter_route_contexts

TESTS = Path(__file__).resolve().parent


def canonical_json(value):
    """按键排序并格式化 JSON，保留数组元素的原有顺序。

    Args:
        value: 可序列化为 JSON 的值。

    Returns:
        保留非 ASCII 字符且以换行结尾的缩进 JSON 字符串。
    """
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def check_snapshot(filename, actual):
    """从测试目录读取 JSON 基线并比较规范化结果，差异写入标准错误。

    Args:
        filename: 相对于测试目录的基线文件名。
        actual: 待比较的可 JSON 序列化值。

    Returns:
        两者一致时为 True，否则为 False。
    """
    expected = json.loads((TESTS / filename).read_text(encoding="utf-8"))
    expected_text = canonical_json(expected)
    actual_text = canonical_json(actual)
    if expected_text == actual_text:
        return True
    sys.stderr.writelines(unified_diff(
        expected_text.splitlines(keepends=True),
        actual_text.splitlines(keepends=True),
        fromfile=filename,
        tofile=f"actual/{filename}",
    ))
    return False


def main():
    """将项目根目录加入模块搜索路径，加载应用后核对两个基线。

    路由列表按路径首次注册的位置去重。全部匹配时输出路径数量。

    Returns:
        两项均匹配时为 0，否则为 1。
    """
    sys.path.insert(0, str(TESTS.parent))
    from app.main import app

    # 展开嵌套路由并保留各路径第一次出现的位置。同一路径可注册多个 HTTP 方法。
    paths = list(dict.fromkeys(
        route.path_format for route in iter_route_contexts(app.routes)
        if isinstance(route.original_route, APIRoute)
    ))
    openapi_ok = check_snapshot("openapi_baseline.json", app.openapi())
    order_ok = check_snapshot("route_order_baseline.json", paths)
    if openapi_ok and order_ok:
        print(f"完整 OpenAPI 契约和 {len(paths)} 条路径的注册顺序均与基线一致。")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
