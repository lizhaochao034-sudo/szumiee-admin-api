import { AntdRegistry } from '@ant-design/nextjs-registry';
import type { Metadata } from 'next';
import '../index.css';
import '../shared/roster-table.css';

export const metadata: Metadata = {
    title: '综合管理后台 · 卓工协会',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
    return (
        <html lang="zh-CN">
            <body>
                <AntdRegistry>{children}</AntdRegistry>
            </body>
        </html>
    );
}
