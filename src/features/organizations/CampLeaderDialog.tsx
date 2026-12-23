// 核对同一期次内多个小组的组长任免。
import { useState } from 'react';
import { Alert, Button, Checkbox, Input, Modal, Space } from 'antd';
import { Pagination } from '../../shared/Pagination';
import { ChangeButton } from './Controls';
import { useOffsetPagination, useResource } from './data';
import type { Group, Page } from './data';

type Candidate = { account_id: string; name: string; username: string | null; group_id: string };
type Props = { groups: Group[]; year: number; refresh: () => void; close: () => void };

// @param props 同一期次的当前组长和版本，以及成功回读回调。
// @returns 可跨页勾选、按小组核对的组长管理弹窗。
export function CampLeaderDialog({ groups, year, refresh, close }: Props) {
    const [query, setQuery] = useState('');
    const [targets, setTargets] = useState<Record<string, Candidate | null>>({});
    const { page, offset, changePage, resetPage } = useOffsetPagination();
    const path = 'camps/' + year;
    const params = new URLSearchParams({ q: query, offset: String(offset), limit: '20' });
    const { data, error } = useResource<Page<Candidate>>(path + '/leader-candidates?' + params, 0);
    const changes = groups.flatMap((group) => {
        const target = targets[group.group_id];
        if (target === undefined || (target?.account_id ?? null) === group.leader_account_id) return [];
        return [{ group, target }];
    });
    const leaders = groups.filter((group) => group.leader_account_id);
    const terms = changes.flatMap(({ group, target }) => [
        ...(group.leader_account_id ? ['撤销 ' + leaderName(group) + '（' + group.name + '）'] : []),
        ...(target ? ['新增 ' + target.name + '（' + group.name + '）'] : []),
    ]);
    const finalCount =
        leaders.length +
        changes.reduce(
            (count, { group, target }) => count + Number(Boolean(target)) - Number(Boolean(group.leader_account_id)),
            0,
        );
    const nextOffset = data?.next_offset;

    function removeChange(groupId: string) {
        setTargets((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== groupId)));
    }

    return (
        <Modal open title="新增 / 管理组长" onCancel={close} footer={null} width={680}>
            <p>按已编组的在训成员选择。每组一名组长，选择同组其他成员会替换该组的拟任组长。</p>
            <Input
                aria-label="搜索组长候选"
                placeholder="搜索候选人姓名、登录账号"
                value={query}
                maxLength={120}
                onChange={(event) => {
                    setQuery(event.target.value);
                    resetPage();
                }}
                allowClear
            />
            {error && <Alert type="error" title={error} />}
            {!data && !error && <p role="status">正在读取候选…</p>}
            {data && !data.items.length && <p>没有匹配的在训候选人</p>}
            <ul className="department-camp-leaders">
                {data?.items.map((candidate) => {
                    const group = groups.find((item) => item.group_id === candidate.group_id);
                    if (!group) return null;
                    const target = targets[candidate.group_id];
                    const present = target === undefined ? group.leader_account_id : target?.account_id;
                    return (
                        <li key={candidate.account_id}>
                            <Checkbox
                                checked={present === candidate.account_id}
                                onChange={(event) => {
                                    if (event.target.checked) {
                                        setTargets((current) => ({ ...current, [candidate.group_id]: candidate }));
                                    } else if (group.leader_account_id === candidate.account_id) {
                                        setTargets((current) => ({ ...current, [candidate.group_id]: null }));
                                    } else {
                                        removeChange(candidate.group_id);
                                    }
                                }}
                            >
                                {candidate.name} · {candidate.username ?? candidate.account_id} · {group.name}
                            </Checkbox>
                        </li>
                    );
                })}
            </ul>
            <Pagination
                label="组长候选分页"
                page={page}
                disabled={!data}
                hasNext={nextOffset != null}
                onChange={(value) => changePage(value, nextOffset)}
            />
            {leaders.length > 0 && (
                <fieldset>
                    <legend>现任组长</legend>
                    <Space wrap>
                        {leaders.map((group) => (
                            <Checkbox
                                key={group.group_id}
                                checked={targets[group.group_id] === null}
                                onChange={(event) =>
                                    event.target.checked
                                        ? setTargets((current) => ({ ...current, [group.group_id]: null }))
                                        : removeChange(group.group_id)
                                }
                            >
                                撤销 {leaderName(group)}（{group.name}）
                            </Checkbox>
                        ))}
                    </Space>
                </fieldset>
            )}
            {changes.length > 0 && (
                <section aria-label="拟变更名单">
                    <ul>
                        {changes.map(({ group, target }) => (
                            <li key={group.group_id}>
                                {group.name} · {leaderName(group)} → {target?.name ?? '撤销'}
                                <Button type="link" onClick={() => removeChange(group.group_id)}>
                                    移除变更
                                </Button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            {changes.length > 100 && <Alert type="warning" title="每次最多调整 100 个小组，请分批提交。" />}
            <ChangeButton
                label="核对组长变更"
                path={path + '/leader-changes'}
                disabled={!changes.length || changes.length > 100}
                body={{
                    changes: changes.map(({ group, target }) => ({
                        group_id: group.group_id,
                        expected_revision: group.revision,
                        leader_account_id: target?.account_id ?? null,
                    })),
                }}
                summary={[...terms, '变更后 ' + finalCount + ' 位组长'].join('；')}
                refresh={refresh}
                onSaved={close}
            />
        </Modal>
    );
}

function leaderName(group: Group) {
    return group.leader_name || group.leader_username || group.leader_account_id || '尚未任命';
}
