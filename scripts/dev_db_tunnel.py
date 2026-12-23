"""使用个人数据库接入密钥建立回环转发。凭据目录内容由负责人单独交付。"""

import argparse
import json
import select
import socketserver
import threading
from contextlib import contextmanager
from pathlib import Path

import paramiko


@contextmanager
def forward(folder, port=None):
    """通过固定主机密钥的 SSH 会话连接唯一授权的 PostgreSQL 入口。

    Args:
        folder: 个人配置解压目录。
        port: 本地回环端口。省略时使用个人配置，零表示临时端口。

    Yields:
        本地实际监听端口。
    """
    config = json.loads((folder / "connection.json").read_text(encoding="utf-8"))
    client = paramiko.SSHClient()
    client.load_host_keys(str(folder / "known_hosts"))
    with client:
        client.connect(
            config["ssh_host"],
            port=config["ssh_port"],
            username="zg_db_link",
            key_filename=str(folder / "db.key"),
            look_for_keys=False,
            allow_agent=False,
            timeout=12,
            auth_timeout=12,
        )
        transport = client.get_transport()
        transport.set_keepalive(20)

        class Session(socketserver.BaseRequestHandler):
            def handle(self):
                """桥接一条 PostgreSQL 连接，所有目的地址由服务器固定。"""
                try:
                    with transport.open_session(timeout=8) as stream:
                        stream.exec_command("db")
                        while True:
                            ready = select.select([self.request, stream], [], [], 45)[0]
                            for src in ready:
                                data = src.recv(65536)
                                if not data:
                                    return
                                (
                                    stream if src is self.request else self.request
                                ).sendall(data)
                            if not transport.is_active():
                                return
                except (OSError, EOFError, paramiko.SSHException):
                    return

        class Local(socketserver.ThreadingTCPServer):
            daemon_threads = True
            # 断线后允许重新绑定处于连接回收期的回环端口，不复用仍在监听的套接字。
            allow_reuse_address = True

        with Local(
            ("127.0.0.1", config["local_port"] if port is None else port), Session
        ) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                yield server.server_address[1]
            finally:
                server.shutdown()
                worker.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("personal", type=Path)
    args = parser.parse_args()
    with forward(args.personal) as local_port:
        print(
            f"已连接，PostgreSQL 在 127.0.0.1:{local_port}，按 Ctrl+C 结束。",
            flush=True,
        )
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
