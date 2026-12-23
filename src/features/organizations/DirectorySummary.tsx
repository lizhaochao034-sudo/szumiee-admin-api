// 展示人员目录页头与未筛选的真实总体统计。
import { Alert, Button } from 'antd';
import { useState, type ReactNode } from 'react';
import { useResource } from './data';
import './directory.css';

type Overview = { members: number | null; schools: number | null; active_assistants: number | null };

// @param props 页头文案和当前会话允许的动作。
// @returns 带英文栏目名的页头。
export function DirectoryHeading(props: { code: string; title: string; note?: string; children?: ReactNode }) {
    return (
        <header className="people-heading">
            <div>
                <small>{props['code']}</small>
                <h1>{props['title']}</h1>
                {props['note'] && <p>{props['note']}</p>}
            </div>
            {props['children']}
        </header>
    );
}

// @param props 选择成员总体或在任助教口径及刷新代数。
// @returns 与名单筛选独立的全局指标卡。
export function DirectorySummary(props: { assistants?: boolean; version?: number }) {
    const [retry, setRetry] = useState(0);
    const { data, error } = useResource<Overview>('overview', retry + (props['version'] || 0));
    const missing = !data && !error ? '读取中' : '暂无统计';
    const count = props['assistants'] ? data?.['active_assistants'] : data?.['members'];

    return (
        <>
            <div className="people-metrics">
                <section>
                    <span>{props['assistants'] ? '助教总人数' : '总成员数'}</span>
                    <strong>{count ?? missing}</strong>
                    <small>人</small>
                    {props['assistants'] && <small>深大协会助教、卓工训练营助教分类人数暂缺</small>}
                </section>
                <section>
                    <span>{props['assistants'] ? '助教来自' : '合作院校'}</span>
                    <strong>{props['assistants'] ? '—' : (data?.['schools'] ?? missing)}</strong>
                    <small>所</small>
                </section>
            </div>
            {error && (
                <Alert
                    type="warning"
                    title={'统计读取失败：' + error}
                    action={<Button onClick={() => setRetry((value) => value + 1)}>重试统计</Button>}
                />
            )}
        </>
    );
}
