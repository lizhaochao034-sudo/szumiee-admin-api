/**
 * @fileoverview 共享路线的发布确认弹窗：展示已保存的名单摘要与提交状态，提交由父组件执行。
 *
 * 人数由父组件传入，是打开弹窗时读取的已保存名单快照（见 ../learning-data/sharedRoutePublication.ts
 * 的名单读取函数），因此弹窗内不再重新拉取；名单未就绪或存在未保存改动时，由父组件
 * 通过 blocked 禁用确认。
 */

import { Modal, Typography } from 'antd';

const { Title } = Typography;

/**
 * 确认首次发布或重新发布共享路线。
 *
 * 只负责确认，不发起请求；live 决定标题是重新发布还是首次发布，busy 期间关闭入口全部失效，
 * 避免提交中的状态被误关。
 *
 * @param props 发布状态、提交限制、路线名称、名单人数以及关闭和确认回调。
 */
export function SharedPublishDialog({
    live,
    busy,
    blocked,
    name,
    count,
    close,
    confirm,
}: {
    live: boolean;
    busy: boolean;
    blocked: boolean;
    name?: string;
    count: number;
    close: () => void;
    confirm: () => void;
}) {
    return (
        <Modal
            open
            centered
            title={live ? '重新发布学习路线' : '发布学习路线'}
            okText="确认发布"
            cancelText="取消"
            confirmLoading={busy}
            okButtonProps={{ className: 'admin-primary-gradient', disabled: blocked }}
            closable={!busy}
            keyboard={!busy}
            mask={{ closable: !busy }}
            cancelButtonProps={{ disabled: busy }}
            onCancel={busy ? undefined : close}
            onOk={confirm}
        >
            <Title level={4}>{name}</Title>
            <p>发布已保存的路线内容。当前已保存名单包含 {count} 人。</p>
        </Modal>
    );
}
