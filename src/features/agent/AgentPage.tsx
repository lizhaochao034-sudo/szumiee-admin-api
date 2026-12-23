// 展示 Agent 配置和用量的服务接入状态。
import { Button, Card, Modal, Radio, Select, Space, Switch } from 'antd';
import './agent-page.css';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

// @returns 保留日周范围、模型及资料配置入口的管理页。
export function AgentPage() {
    const [params, setParams] = useSearchParams();
    const period = params.get('period') === 'week' ? 'week' : 'day';
    const [agent, setAgent] = useState('coordinator');
    const [creating, setCreating] = useState(false);
    const scope = agent === 'coordinator' ? '统筹 Agent' : '子 Agent';

    return (
        <section className="agent-management">
            <header>
                <h1>Agent 管理</h1>
            </header>
            <Space orientation="vertical" size="large" style={{ width: '100%' }}>
                <Card className="agent-usage">
                    <div className="agent-usage-head">
                        <div>
                            <small>PLATFORM USAGE</small>
                            <h2>全平台使用情况</h2>
                            <p>全平台用户 · 统计暂不可用</p>
                        </div>
                        <Radio.Group
                            value={period}
                            optionType="button"
                            options={[
                                { value: 'day', label: '日' },
                                { value: 'week', label: '周' },
                            ]}
                            onChange={(event) => {
                                const next = new URLSearchParams(params);

                                next.set('period', event.target.value);
                                setParams(next, { replace: true });
                            }}
                        />
                    </div>
                    <dl className="agent-metrics">
                        <div>
                            <dt>{period === 'week' ? '周' : '日'} Token 总量</dt>
                            <dd>待接入</dd>
                        </div>
                        <div>
                            <dt>费用</dt>
                            <dd>价格表未接入</dd>
                        </div>
                        <div>
                            <dt>统计范围</dt>
                            <dd>全平台用户</dd>
                        </div>
                    </dl>
                    <section className="agent-trend">
                        <h3>Token 使用趋势</h3>
                        <p role="status">
                            {period === 'week' ? '本周' : '本日'} Token 用量暂不可用，等待遥测服务接入。
                        </p>
                    </section>
                    <details>
                        <summary>查看用量明细（Token）</summary>
                        <p>分时用量暂不可用。</p>
                    </details>
                </Card>
                <Card
                    title="Agent 配置"
                    extra={
                        <Button type="primary" onClick={() => setCreating(true)}>
                            新增 Agent
                        </Button>
                    }
                >
                    <div className="agent-editor">
                        <aside>
                            <label>
                                配置对象{' '}
                                <Select
                                    value={agent}
                                    aria-label="配置对象"
                                    onChange={setAgent}
                                    options={[
                                        { value: 'coordinator', label: '外层 / 统筹 Agent' },
                                        { value: 'children', label: '子 Agent（目录待接入）' },
                                    ]}
                                />
                            </label>
                        </aside>
                        <section>
                            <h3>模型配置</h3>
                            {agent === 'coordinator' ? (
                                <p>统筹独立配置，无启停开关。</p>
                            ) : (
                                <label>
                                    子 Agent 启停 <Switch disabled aria-label="启停服务未接入" />
                                </label>
                            )}
                            <label>
                                模型 <Select disabled aria-label="模型" placeholder="模型目录未接入" />
                            </label>
                            <label>
                                检索模型 <Select disabled aria-label="检索模型" placeholder="检索模型目录未接入" />
                            </label>
                        </section>
                        <section aria-label={scope + '资料范围'}>
                            <h3>资料可用范围</h3>
                            <p>暂不支持查询、添加或下架授权资料。</p>
                            <Space wrap>
                                <Button disabled>选择资料</Button>
                                <Button disabled>上传并加入</Button>
                                <Button disabled>从当前范围下架</Button>
                            </Space>
                        </section>
                        <Space>
                            <Button type="primary" disabled>
                                保存配置
                            </Button>
                            <Button disabled>取消编辑</Button>
                        </Space>
                    </div>
                </Card>
            </Space>
            <Modal
                width={640}
                title="新增 Agent"
                open={creating}
                onCancel={() => setCreating(false)}
                footer={[
                    <Button key="cancel" onClick={() => setCreating(false)}>
                        关闭
                    </Button>,
                    <Button key="create" type="primary" disabled>
                        确认新增
                    </Button>,
                ]}
            >
                <p>暂时无法创建 Agent。</p>
                <fieldset className="agent-create-fields" disabled>
                    <legend>新 Agent 配置</legend>
                    <label>
                        稳定标识 <input maxLength={48} />
                    </label>
                    <label>
                        名称 <input maxLength={60} />
                    </label>
                    <label>
                        生成模型{' '}
                        <select>
                            <option>目录待接入</option>
                        </select>
                    </label>
                    <label>
                        检索模型{' '}
                        <select>
                            <option>目录待接入</option>
                        </select>
                    </label>
                    <label>
                        <input type="checkbox" /> Agent 可用
                    </label>
                </fieldset>
            </Modal>
        </section>
    );
}
