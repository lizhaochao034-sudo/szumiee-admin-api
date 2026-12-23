"""验证数据库连接池能按环境限制并发连接数。"""

import os
from unittest import TestCase
from unittest.mock import patch

from app.core.database import database_engine


class DatabasePoolTests(TestCase):
    """检查配置映射到 SQLAlchemy 连接池参数。"""

    @patch("app.core.database.sa.create_engine")
    def test_pool_overflow_can_be_limited_for_ssh_forwarding(self, create_engine):
        with patch.dict(
            os.environ,
            {
                "ADMIN_DATABASE_POOL_SIZE": "4",
                "ADMIN_DATABASE_POOL_MAX_OVERFLOW": "0",
                "ADMIN_DATABASE_POOL_TIMEOUT": "20",
            },
            clear=False,
        ):
            database_engine("postgresql://admin@127.0.0.1:56434/example")

        options = create_engine.call_args.kwargs
        self.assertEqual(options["pool_size"], 4)
        self.assertEqual(options["max_overflow"], 0)
        self.assertEqual(options["pool_timeout"], 20)


if __name__ == "__main__":
    import unittest

    unittest.main()
