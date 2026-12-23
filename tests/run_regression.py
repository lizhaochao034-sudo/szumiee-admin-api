"""运行管理员 API 的隔离数据库回归场景。

用法：.venv/bin/python tests/run_regression.py [suite ...]。省略场景名时运行全部场景。
"""

import argparse
from pathlib import Path
import subprocess
import sys

TESTS = Path(__file__).resolve().parent
SUITES = {
    "readiness": "check_readiness.py",
    "course": "shared_course_create.py",
    "route": "shared_route_draft.py",
    "task": "shared_task_write.py",
    "assignment": "shared_assignment_write.py",
    "distribution": "shared_route_distribution.py",
    "progress": "shared_learning_progress.py",
}
SUITES.update({path.stem.removesuffix("_postgres"): path.name
               for path in sorted(TESTS.glob("*_postgres.py"))})
SUITES["course_versions"] = "shared_course_versions.py"


def main():
    """解析命令行场景名，依次启动对应脚本并输出通过数量和失败名单。

    Returns:
        所选场景全部通过时为 0，有任一失败时为 1。

    Raises:
        SystemExit: 命令行参数无效、请求帮助或指定了未知场景。
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", nargs="*", help="可选场景：" + ", ".join(SUITES))
    args = parser.parse_args()
    selected = dict.fromkeys(args.suite or SUITES)
    if unknown := selected.keys() - SUITES.keys():
        parser.error("未知场景：" + ", ".join(sorted(unknown)))

    failed = []
    for suite in selected:
        print(f"=== {suite} ===", flush=True)
        result = subprocess.run([sys.executable, str(TESTS / SUITES[suite])], cwd=TESTS.parent)
        if result.returncode:
            failed.append(suite)
    print(f"{len(selected) - len(failed)}/{len(selected)} 组通过")
    if failed:
        print("失败场景：" + ", ".join(failed), file=sys.stderr)
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
