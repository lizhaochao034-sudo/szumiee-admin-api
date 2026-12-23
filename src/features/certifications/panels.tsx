// 提供工作台的分页、筛选与请求反馈控件。
import { Button, Space } from 'antd';
import type { ReactNode } from 'react';

// @param props 数据状态及刷新操作。
// @returns 请求反馈与下一步操作。
export function Status(props: { error?: string; ready: boolean; empty?: boolean; refresh: () => void }) {
    if (!props.error && props.ready && !props.empty) return null;
    return (
        <p role="status">
            {props.error || (props.ready ? '暂无匹配记录' : '正在读取…')}{' '}
            {props.error && <Button onClick={props.refresh}>重试</Button>}
        </p>
    );
}

// @param props 游标与当前页。
// @returns 服务端分页按钮。
export function Pager(props: { offset: number; next?: number | null; change: (offset: number) => void }) {
    return (
        <Space>
            <Button disabled={!props.offset} onClick={() => props.change(Math.max(0, props.offset - 20))}>
                上一页
            </Button>
            <Button disabled={props.next == null} onClick={() => props.change(props.next!)}>
                下一页
            </Button>
        </Space>
    );
}

// @param props 工作台标题和内容。
// @returns 与后台外壳一致的内容容器。
export function Panel(props: { title: string; caption: string; actions: ReactNode; children: ReactNode }) {
    return (
        <div className="cert-panel cert-workspace">
            <header className="cert-heading">
                <div>
                    <small>{props['caption']}</small>
                    <h1>{props['title']}</h1>
                </div>
                <div className="cert-row">{props['actions']}</div>
            </header>
            {props['children']}
        </div>
    );
}
