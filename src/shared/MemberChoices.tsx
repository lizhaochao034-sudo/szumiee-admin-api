import { useState } from 'react';
import { Alert, Checkbox, Input, Empty, Spin } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import type { DirectoryRow } from './useDirectory';
import './member-choices.css';

export function MemberChoices({
    rows,
    error,
    ids,
    change,
    blocked,
    hideEmptyHint,
    limit,
}: {
    rows?: DirectoryRow[];
    error: string;
    ids: string[];
    change: (ids: string[]) => void;
    hideEmptyHint?: boolean;
    blocked?: (row: DirectoryRow) => string;
    limit: number;
}) {
    const [query, search] = useState('');
    const keyword = query.trim().toLowerCase();
    const matches = rows?.filter((m) =>
        [m.name, m.username, m.account_id].some((v) => v?.toLowerCase().includes(keyword)),
    );
    return (
        <div className="zg-choices">
            <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索姓名或账号"
                value={query}
                onChange={(e) => search(e.target.value)}
            />
            <div className="zg-choice-list" key={keyword}>
                {error ? (
                    <Alert type="error" title={error} />
                ) : !matches ? (
                    <Spin />
                ) : !matches.length ? (
                    <Empty description="暂无匹配成员" />
                ) : (
                    matches.map((m) => {
                        const id = m.account_id,
                            checked = ids.includes(id),
                            note = blocked?.(m);
                        return (
                            <Checkbox
                                key={id}
                                checked={checked}
                                disabled={!!note || (!checked && ids.length >= limit)}
                                onChange={() => change(checked ? ids.filter((v) => v !== id) : [...ids, id])}
                            >
                                <span className="zg-avatar">
                                    {Array.from(m.name || m.username || id)
                                        .slice(-2)
                                        .join('')}
                                </span>
                                <span>
                                    <strong>{m.name || '—'}</strong>
                                    <small>{m.username || id}</small>
                                </span>
                                <small>{note || m.department || '未分配'}</small>
                            </Checkbox>
                        );
                    })
                )}
            </div>
            {(ids.length > 0 || !hideEmptyHint) && (
                <small>
                    {ids.length
                        ? '已选 ' + ids.length + ' 人' + (ids.length >= limit ? '，已达到选择上限' : '')
                        : '勾选一个或多个成员后确认。'}
                </small>
            )}
        </div>
    );
}
