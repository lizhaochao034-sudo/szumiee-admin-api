/**
 * @fileoverview 提供跨后台页面的 Agent 入口，以及只保存草稿的对话面板。
 *
 * 浮窗挂载在 AdminLayout 内，随后台框架常驻；面板内容当前为占位，发送按钮禁用，
 * 尚未接入对话服务，因此输入内容不会产生任何请求。
 * 草稿存放在组件内部，管理员身份变化时 AdminLayout 以 identity.id 作为 key 重建本组件，草稿随之清空。
 */

import { CloseOutlined, MessageOutlined } from '@ant-design/icons';
import { Button, Input, Tooltip } from 'antd';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import styles from './AdminAgentChat.module.css';

/**
 * 渲染管理员 Agent 浮窗，开合状态和输入草稿保存在组件内部。
 *
 * 面板打开后焦点移入对话区域，关闭时交还触发器；输入法组合期间不拦截 Escape，
 * 避免打断中文选词。当前仅收集草稿，发送按钮保持禁用，接入对话服务前不会提交。
 */
export default function AdminAgentChat() {
    // 面板 ID 由 useId 生成，同一页面多次挂载也不会与标题、aria-controls 冲突。
    const panelId = useId();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState('');
    const [historyOpen, setHistoryOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLElement>(null);

    // 打开后将焦点移到面板，键盘用户可直接进入对话区域。
    useLayoutEffect(() => {
        if (open) panel.current?.focus();
    }, [open]);

    /**
     * 收起当前面板，让焦点回到浮窗触发器。
     *
     * 面板是条件渲染的，按钮点击后节点会被移除；不主动移动焦点会落到 body 上，键盘用户失去位置。
     */
    function close() {
        setOpen(false);
        trigger.current?.focus();
    }

    // 触发器常驻，面板按需渲染：未打开时不进入可访问性树，也不占用布局空间。
    return (
        <div
            className={styles.widget}
            onKeyDown={(event) => {
                // 输入法选词时保留 Escape 的默认行为。
                if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
                    event.stopPropagation();
                    close();
                }
            }}
        >
            {open && (
                <section
                    id={panelId}
                    ref={panel}
                    tabIndex={-1}
                    role="dialog"
                    aria-labelledby={panelId + '-title'}
                    className={styles.panel}
                >
                    <header className={styles.header}>
                        <h2 id={panelId + '-title'}>管理员 Agent</h2>
                        <Button type="text" icon={<CloseOutlined />} aria-label="收起对话窗口" onClick={close} />
                    </header>
                    <div className={styles.messages}>
                        <Button aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
                            会话历史
                        </Button>
                        {historyOpen && (
                            <aside aria-label="会话历史">
                                <p>历史记录服务未接入。</p>
                            </aside>
                        )}
                        <p role="status">对话服务待接入</p>
                    </div>
                    <div className={styles.composer}>
                        <Input.TextArea
                            rows={2}
                            maxLength={2000}
                            aria-label="消息草稿"
                            placeholder="输入消息草稿"
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                        />
                        <Button disabled aria-label="附件服务未接入">
                            附件
                        </Button>
                        <Button type="primary" aria-label="发送" disabled>
                            发送
                        </Button>
                        {draft && <Button onClick={() => setDraft('')}>放弃草稿</Button>}
                    </div>
                </section>
            )}
            <Tooltip title="管理员 Agent">
                <Button
                    ref={trigger}
                    type="primary"
                    shape="circle"
                    className={styles.trigger}
                    icon={<MessageOutlined />}
                    aria-label="管理员 Agent"
                    aria-expanded={open}
                    aria-haspopup="dialog"
                    aria-controls={open ? panelId : undefined}
                    onClick={() => {
                        if (open) close();
                        else setOpen(true);
                    }}
                />
            </Tooltip>
        </div>
    );
}
