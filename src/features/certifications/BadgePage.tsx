import { FilterChips } from '../../shared/RosterControls';
import FilterSelect from '../../shared/FilterSelect';
import { usePagedRows } from '../../shared/usePagedRows';
import { FilterOutlined, SearchOutlined } from '@ant-design/icons';
import { Popover, Input } from 'antd';
// 浏览、制作徽章，核对多人颁发并查询历史流水。
import { useAdminSession } from '../auth/session';
import { Button, Modal, Tabs } from 'antd';
import { Pagination } from '../../shared/Pagination';
import { useEffect, useRef, useState } from 'react';
import { query, request, useAction, useRead, type Page } from './data';
import { Panel, Status, Pager } from './panels';
import { saveBadgeDefinition, uploadBadgeIcon, type Badge } from './badgeDefinition';
import './cert.css';
import './badge-page.css';

type LocalIcon = {
    file: File;
    url: string;
    confirmed?: { fileId: string; version: number };
};
type BadgeListing = Page<Badge & { awarded_count: number }> & { badge_total: number; award_total: number };
type Member = { account_id: string; name: string; username: string };
type Award = {
    badge_award_id: string;
    owner_id: string;
    owner_name?: string | null;
    username?: string | null;
    badge_name?: string | null;
    badge_id: string;
    awarded_at: number;
    operator_id: string;
    operator_name?: string | null;
    reason: string | null;
};
const types: Record<string, string> = { activity: '活动', project: '项目', study: '学习' };
const BADGE_NAME_LIMIT = 40;
const BADGE_INTRO_LIMIT = 500;
const blank: Badge = {
    badge_id: '',
    name: '',
    intro: '',
    image_url: '',
    type: 'study',
    status: 'active',
    version: 0,
};

function validImage(value: string) {
    try {
        return new URL(value).protocol === 'https:';
    } catch {
        return false;
    }
}

function Ledger({
    changeSearch,
    reset,
    revision,
    search,
    offset,
    jump,
}: {
    revision: number;
    search: string;
    reset: () => void;
    changeSearch: (value: string) => void;
    offset: number;
    jump: (offset: number) => void;
}) {
    const [filters, filter] = useState({
        badge_id: '',
        account_id: '',
        awarded_from: '',
        awarded_before: '',
    });
    const [retry, refresh] = useState(0);
    const [detail, showDetail] = useState<Award | null>(null);
    const params = { ...filters, q: search };
    for (const k of ['awarded_from', 'awarded_before'] as const) {
        if (params[k]) params[k] = String(new Date(params[k] + 'T00:00:00').getTime());
    }
    const all = usePagedRows<Award>('badge-awards', revision + retry);
    const suffix = (obj: Record<string, string>) =>
        new URLSearchParams(Object.entries(obj).filter(([, v]) => v.trim())).toString();
    const qs = suffix(params);
    const results = usePagedRows<Award>(qs ? 'badge-awards?' + qs : null, revision + retry);
    const { rows, error } = qs ? results : all;
    const data = {
        data: rows
            ? { items: rows.slice(offset, offset + 20), next_offset: offset + 20 < rows.length ? offset + 20 : null }
            : undefined,
        error,
    };
    function options(member: boolean) {
        const entries = new Map<string, string>();
        for (const a of all.rows ?? [])
            entries.set(
                member ? a.owner_id : a.badge_id,
                member
                    ? (a.owner_name || '历史成员') + (a.username ? ' · ' + a.username : '')
                    : a.badge_name || '历史徽章',
            );
        return Array.from(entries, ([value, label]) => ({ value, label })).sort((a, b) =>
            a.label.localeCompare(b.label, 'zh-CN'),
        );
    }
    function apply(key: keyof typeof filters, v: string) {
        filter({ ...filters, [key]: v });
        jump(0);
    }
    function heading(title: string, key: 'badge_id' | 'account_id' | 'date') {
        const date = key === 'date';
        const active = date ? filters.awarded_from || filters.awarded_before : filters[key];
        return (
            <th scope="col">
                <Popover
                    placement="top"
                    trigger="click"
                    content={
                        date ? (
                            <div className="zg-dates">
                                {(['awarded_from', 'awarded_before'] as const).map((k, i) => (
                                    <label key={k}>
                                        {i ? '截止日（不含）' : '起始日（含）'}
                                        <input
                                            type="date"
                                            value={filters[k]}
                                            onChange={(e) => apply(k, e.target.value)}
                                        />
                                    </label>
                                ))}
                            </div>
                        ) : (
                            <FilterSelect
                                label={title}
                                options={options(key === 'account_id')}
                                loading={!all.rows && !all.error}
                                value={filters[key]}
                                change={(v) => apply(key, v)}
                            />
                        )
                    }
                >
                    <button className="zg-filter" aria-label={title + '筛选'} aria-pressed={!!active}>
                        {title}
                        <FilterOutlined />
                    </button>
                </Popover>
            </th>
        );
    }
    return (
        <section className="zg-ledger roster-panel">
            <div className="roster-toolbar">
                <Input
                    allowClear
                    prefix={<SearchOutlined />}
                    aria-label="搜索颁发记录"
                    placeholder="搜索成员姓名、账号或徽章"
                    value={search}
                    onChange={(event) => {
                        changeSearch(event.target.value);
                        jump(0);
                    }}
                />
                <div className="zg-count">
                    筛选结果 <strong>{rows?.length ?? '—'}</strong> 条{' '}
                    <Button
                        disabled={!qs}
                        onClick={() => {
                            filter({ badge_id: '', account_id: '', awarded_from: '', awarded_before: '' });
                            reset();
                            jump(0);
                        }}
                    >
                        清空筛选
                    </Button>
                </div>
            </div>
            <FilterChips
                items={[
                    [
                        '搜索',
                        search,
                        () => {
                            reset();
                            jump(0);
                        },
                    ],
                    [
                        '徽章名称',
                        filters.badge_id ? options(false).find((o) => o.value === filters.badge_id)?.label : '',
                        () => apply('badge_id', ''),
                    ],
                    [
                        '成员姓名',
                        filters.account_id ? options(true).find((o) => o.value === filters.account_id)?.label : '',
                        () => apply('account_id', ''),
                    ],
                    ['起始日（含）', filters.awarded_from, () => apply('awarded_from', '')],
                    ['截止日（不含）', filters.awarded_before, () => apply('awarded_before', '')],
                ]}
            />
            <Status
                ready={!!data.data}
                error={data.error}
                empty={!data.data?.items.length}
                refresh={() => refresh((n) => n + 1)}
            />
            <article className="cert-table-wrap cert-badge-ledger" aria-label="颁发记录表">
                <table className="roster-table">
                    <thead>
                        <tr>
                            {heading('徽章名称', 'badge_id')}
                            {heading('成员姓名', 'account_id')}
                            <th>账号</th>
                            <th>颁发管理员</th>
                            {heading('颁发时间', 'date')}
                        </tr>
                    </thead>
                    <tbody>
                        {data.data?.items.map((award) => (
                            <tr key={award['badge_award_id']}>
                                <td>
                                    <button
                                        type="button"
                                        className="cert-badge-ledger-detail"
                                        aria-label={'查看颁发详情：' + (award['badge_name'] || award['badge_id'])}
                                        onClick={() => showDetail(award)}
                                    >
                                        {award['badge_name'] || award['badge_id']}
                                    </button>
                                </td>
                                <td>{award['owner_name'] || '历史成员'}</td>
                                <td>{award['username'] || '—'}</td>
                                <td>{award['operator_name']?.trim() || award['operator_id']}</td>
                                <td>{new Date(award['awarded_at']).toLocaleString('zh-CN', { hour12: false })}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </article>
            <Pagination
                page={Math.floor(offset / 20) + 1}
                hasNext={data.data?.next_offset != null}
                onChange={(page) => jump((page - 1) * 20)}
                totalPages={rows ? Math.max(1, Math.ceil(rows.length / 20)) : undefined}
                label="颁发记录分页"
            />
            <Modal open={!!detail} title="颁发详情" footer={null} onCancel={() => showDetail(null)}>
                {detail && (
                    <dl>
                        <dt>获得成员</dt>
                        <dd>{detail['owner_name'] || detail['owner_id']}</dd>
                        <dt>颁发管理员</dt>
                        <dd>{detail['operator_name']?.trim() || detail['operator_id']}</dd>
                        <dt>颁发原因</dt>
                        <dd>{detail['reason'] || '未填写'}</dd>
                    </dl>
                )}
            </Modal>
        </section>
    );
}

function BadgeIcon({ url, name }: { url: string; name: string }) {
    const [failed, setFailed] = useState(false);
    if (!url || failed)
        return (
            <span className="cert-badge-icon-missing" role="img" aria-label={name + '图标不可用'}>
                <span aria-hidden="true">★</span>
            </span>
        );
    return <img src={url} alt={name + '图标'} referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

type CatalogFilters = { q: string; type: string; status: string };

function Definitions({
    revision,
    reload,
    editing,
    edit,
    filters,

    data,
    offset,
    jump,
}: {
    revision: number;
    reload: () => void;
    editing: Badge | null;
    edit: (badge: Badge | null) => void;
    filters: CatalogFilters;

    data: { data?: BadgeListing; error?: string };
    offset: number;
    jump: (offset: number) => void;
}) {
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v.trim())).toString();
    const matches = usePagedRows<Badge>(qs ? 'badges?' + qs : null, revision);
    const count = qs ? matches.rows?.length : data.data?.badge_total;
    const canWrite = useAdminSession().identity.write_capabilities?.['badge_write'] === true;
    const [original, setOriginal] = useState<Badge>();
    const [target, grant] = useState<Badge | null>(null);
    const [source, setSource] = useState('file');
    const fileInput = useRef<HTMLInputElement>(null);
    const [localIcon, setLocalIcon] = useState<LocalIcon>();
    const [needsReload, setNeedsReload] = useState(false);
    const [needsReselection, setNeedsReselection] = useState(false);
    const previewUrl = localIcon?.url;
    const [image, setImage] = useState('');
    const [iconError, setIconError] = useState('');
    const [search, searchFor] = useState('');
    const [memberOffset, jumpMember] = useState(0);
    const [chosen, select] = useState<Member[]>([]);
    const [reason, explain] = useState('');
    const [confirm, review] = useState(false);
    const key = useRef({ payload: '', id: '' });
    const action = useAction();
    const awardAction = useAction();
    const members = useRead<Page<Member>>(target ? 'members' + query({ q: search }, memberOffset) : null, revision);
    const memberParams = new URLSearchParams();
    members.data?.items.forEach((member) => memberParams.append('account_ids', member['account_id']));
    const awarded = useRead<string[]>(
        target && memberParams.size
            ? 'badges/' + encodeURIComponent(target['badge_id']) + '/awarded-owners?' + memberParams
            : null,
        revision,
    );
    useEffect(
        () => () => {
            if (previewUrl) URL.revokeObjectURL(previewUrl);
        },
        [previewUrl],
    );

    // 弹窗动画可能复用原生文件框，关闭前同步清掉选图、预览及已确认的回执。
    function clearLocalIcon() {
        if (fileInput.current) fileInput.current.value = '';
        setLocalIcon(undefined);
        setNeedsReselection(false);
        setIconError('');
        action.clearMessage();
    }

    function openEdit(b: Badge) {
        if (!canWrite) return void action.run(async () => '当前会话未开放徽章管理');
        clearLocalIcon();
        setNeedsReload(false);
        setOriginal(b);
        edit({ ...b });
        setSource(b['icon_file_id'] || !b['image_url'] ? 'file' : 'url');
        setImage(b['icon_file_id'] || b['image_url']);
    }

    function closeEditor(shouldReload: boolean) {
        clearLocalIcon();
        edit(null);
        if (shouldReload) reload();
    }

    function chooseExistingIcon(value: string) {
        clearLocalIcon();
        setImage(value);
    }

    function chooseIcon(input: HTMLInputElement) {
        const file = input.files?.[0];

        setIconError('');
        if (!file) {
            setLocalIcon(undefined);
            return;
        }

        if (
            !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
            !file.size ||
            file.size > 5 * 1024 * 1024
        ) {
            input.value = '';
            setLocalIcon(undefined);
            setIconError('请选择 5 MiB 以内的非空 PNG、JPG 或 WebP 图片。');
            return;
        }

        action.clearMessage();
        setNeedsReselection(false);
        setLocalIcon({ file, url: URL.createObjectURL(file) });
    }

    async function saveBadge() {
        if (!canWrite) throw new Error('当前会话未开放徽章管理');
        if (!editing || needsReload || needsReselection) throw new Error('请先核对徽章和图标。');
        let icon = localIcon?.confirmed;

        if (localIcon && !icon) {
            icon = await uploadBadgeIcon(localIcon.file);
            if (!icon) {
                setNeedsReselection(true);
                return '图标上传结果待核对，请先查看资料库，再重新选图。';
            }

            // 同一份选图的定义被明确拒绝后，可以只重试定义。
            setLocalIcon({ ...localIcon, confirmed: icon });
        }

        const chosen = icon ?? (source === 'file' ? { fileId: image.trim().toLowerCase() } : { url: image.trim() });
        const result = await saveBadgeDefinition(editing, original, chosen);

        if ('message' in result) {
            setNeedsReload(true);
            return result.message;
        }

        closeEditor(true);
        return '已保存徽章定义 · ' + result.saved['name'];
    }

    async function awardBadge() {
        if (!canWrite) throw new Error('当前会话未开放徽章管理');
        if (!target) throw new Error('请选择启用的徽章');
        const account_ids = chosen.map((a) => a['account_id']);
        const payload = JSON.stringify([target['badge_id'], account_ids, reason.trim()]);
        if (key.current.payload !== payload) key.current = { payload, id: crypto.randomUUID() };
        const result = await (
            await request('badges/' + encodeURIComponent(target['badge_id']) + '/awards', {
                account_ids,
                reason: reason.trim(),
                idempotency_key: key.current.id,
            })
        ).json();
        grant(null);
        review(false);
        reload();
        return '新颁发 ' + result['created'].length + ' 人，已获得 ' + result['already_awarded'].length + ' 人';
    }
    return (
        <section>
            <Status ready={!!data.data} error={data.error} empty={!data.data?.items.length} refresh={reload} />
            <div className="cert-badge-grid">
                {data.data?.items.map((b) => (
                    <article key={b['badge_id']} className="cert-badge-tile">
                        <BadgeIcon key={b['image_url']} url={b['image_url']} name={b['name']} />
                        <strong>{b['name']}</strong>
                        <p>{b['intro'] || '暂无介绍'}</p>
                        <small>
                            {types[b['type']]} · {b['status'] === 'active' ? '启用' : '停用'}
                        </small>
                        <small>
                            {b['awarded_count'] == null
                                ? '获颁人数暂不可用'
                                : '已颁发给 ' + b['awarded_count'] + ' 位成员'}
                        </small>
                        <div className="cert-row">
                            <Button aria-disabled={!canWrite || undefined} onClick={() => openEdit(b)}>
                                编辑
                            </Button>
                            <Button
                                type="primary"
                                disabled={b['status'] !== 'active'}
                                aria-disabled={!canWrite || undefined}
                                onClick={() => {
                                    if (!canWrite) {
                                        return void awardAction.run(async () => '当前会话未开放徽章管理');
                                    }
                                    grant(b);
                                    select([]);
                                    explain('');
                                    searchFor('');
                                    jumpMember(0);
                                    review(false);
                                }}
                            >
                                颁发徽章
                            </Button>
                        </div>
                    </article>
                ))}
            </div>
            <footer className="zg-badge-footer">
                共 {count ?? '—'} 枚徽章
                <Pagination
                    label="徽章分页"
                    page={offset / 20 + 1}
                    totalPages={count == null ? undefined : Math.max(1, Math.ceil(count / 20))}
                    hasNext={data.data?.next_offset != null}
                    onChange={(p) => jump((p - 1) * 20)}
                />
            </footer>
            <p role="status">{action.message}</p>
            {!target && <p role="status">{awardAction.message}</p>}
            <Modal
                open={!!editing}
                title={editing?.['badge_id'] ? '编辑徽章' : '新建徽章'}
                width={500}
                cancelText="取消"
                okText="保存徽章"
                confirmLoading={action.busy}
                okButtonProps={{
                    autoInsertSpace: false,
                    disabled:
                        needsReload ||
                        needsReselection ||
                        !!iconError ||
                        !editing?.name.trim() ||
                        (editing.name !== original?.name && editing.name.trim().length > BADGE_NAME_LIMIT) ||
                        (editing.intro !== original?.intro && editing.intro.trim().length > BADGE_INTRO_LIMIT) ||
                        (!localIcon && (!editing.badge_id || !image.trim())) ||
                        (!localIcon && source === 'url' && !validImage(image.trim())),
                }}
                cancelButtonProps={{ autoInsertSpace: false, disabled: action.busy }}
                onOk={() => void action.run(saveBadge)}
                onCancel={() => {
                    if (!action.busy) closeEditor(needsReload);
                }}
            >
                {editing && (
                    <div className="cert-badge-editor">
                        <div className="cert-badge-editor-preview">
                            {previewUrl || editing['image_url'] ? (
                                <BadgeIcon
                                    key={previewUrl || editing['image_url']}
                                    url={previewUrl || editing['image_url']}
                                    name="徽章"
                                />
                            ) : (
                                <span>上传徽章图片</span>
                            )}
                        </div>
                        <label>
                            {editing.badge_id ? '替换徽章图片' : '徽章图片（必填）'}
                            <input
                                ref={fileInput}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                aria-describedby="badge-icon-hint"
                                disabled={action.busy || needsReload}
                                aria-invalid={!!iconError}
                                onChange={(event) => chooseIcon(event.currentTarget)}
                            />
                        </label>
                        <p id="badge-icon-hint">支持 PNG、JPG、WebP，大小不超过 5 MiB，建议使用正方形图片。</p>
                        {iconError && <p role="alert">{iconError}</p>}
                        <label>
                            徽章名称（必填）
                            <input
                                value={editing.name}
                                maxLength={BADGE_NAME_LIMIT}
                                disabled={action.busy}
                                placeholder="例如：学习之星"
                                onChange={(event) => edit({ ...editing, name: event.target.value })}
                            />
                        </label>
                        <div className="cert-badge-editor-field">
                            <label htmlFor="badge-editor-intro">徽章介绍</label>
                            <textarea
                                id="badge-editor-intro"
                                value={editing.intro}
                                maxLength={BADGE_INTRO_LIMIT}
                                disabled={action.busy}
                                placeholder="介绍这枚徽章的含义"
                                onChange={(event) => edit({ ...editing, intro: event.target.value })}
                            />
                        </div>
                        {editing.badge_id && (
                            <details>
                                <summary>徽章类型、状态与图标来源</summary>
                                <label>
                                    徽章类型
                                    <select
                                        value={editing.type}
                                        disabled={action.busy}
                                        onChange={(event) => edit({ ...editing, type: event.target.value })}
                                    >
                                        {Object.entries(types).map(([key, label]) => (
                                            <option key={key} value={key}>
                                                {label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    启用状态
                                    <select
                                        value={editing.status}
                                        disabled={action.busy}
                                        onChange={(event) => edit({ ...editing, status: event.target.value })}
                                    >
                                        <option value="active">启用</option>
                                        <option value="disabled">停用</option>
                                    </select>
                                </label>
                                <label>
                                    图标来源
                                    <select
                                        value={source}
                                        disabled={action.busy || needsReload}
                                        onChange={(event) => {
                                            setSource(event.target.value);
                                            chooseExistingIcon('');
                                        }}
                                    >
                                        <option value="file">固定资料图标</option>
                                        <option value="url">外部 HTTPS 图标</option>
                                    </select>
                                </label>
                                <label>
                                    {source === 'file' ? '资料文件 ID' : 'HTTPS 地址'}
                                    <input
                                        value={image}
                                        disabled={action.busy || needsReload}
                                        onChange={(event) => chooseExistingIcon(event.target.value)}
                                    />
                                </label>
                            </details>
                        )}
                        {action.message && <p role="status">{action.message}</p>}
                    </div>
                )}
            </Modal>
            <Modal
                open={!!target}
                title={confirm ? '核对颁发名单' : '选择徽章接收成员'}
                confirmLoading={awardAction.busy}
                width={780}
                cancelText={confirm ? '返回选择' : '取消'}
                okText={confirm ? '确认颁发' : '下一步：核对颁发'}
                cancelButtonProps={{ autoInsertSpace: false, disabled: awardAction.busy }}
                okButtonProps={{
                    autoInsertSpace: false,
                    disabled: !chosen.length || !reason.trim() || (!confirm && !!awarded.error),
                }}
                onOk={() => (confirm ? void awardAction.run(awardBadge) : review(true))}
                onCancel={() => {
                    if (!awardAction.busy) {
                        if (confirm) review(false);
                        else grant(null);
                    }
                }}
            >
                <div className="cert-badge-issuer">
                    {target && (
                        <header className="cert-badge-issuer-summary">
                            <BadgeIcon key={target['badge_id']} url={target['image_url']} name={target['name']} />
                            <div>
                                <strong>{target['name']}</strong>
                                <p>{target['intro'] || '暂无介绍'}</p>
                            </div>
                        </header>
                    )}
                    {confirm ? (
                        <>
                            <p>已选择 {chosen.length} 位成员</p>
                            <ul className="cert-badge-issuer-list" aria-label="待颁发名单">
                                {chosen.map((member) => (
                                    <li key={member['account_id']}>
                                        {member['name']}（{member['username']}）
                                    </li>
                                ))}
                            </ul>
                            <p>颁发原因：{reason.trim()}</p>
                        </>
                    ) : (
                        <>
                            <label>
                                搜索成员
                                <input
                                    type="search"
                                    placeholder="输入姓名、账号"
                                    value={search}
                                    onChange={(event) => {
                                        searchFor(event.target.value);
                                        jumpMember(0);
                                    }}
                                />
                            </label>
                            <p role="status">已选择 {chosen.length} 位成员</p>
                            <div className="cert-badge-issuer-list" role="group" aria-label="候选成员">
                                <Status
                                    ready={!!members.data}
                                    error={members.error}
                                    empty={!members.data?.items.length}
                                    refresh={reload}
                                />
                                {!!members.data?.items.length && !awarded.data && !awarded.error && (
                                    <p role="status">正在核对已获颁成员…</p>
                                )}
                                {awarded.error && (
                                    <div role="alert">
                                        无法核对已获颁成员。
                                        <Button size="small" onClick={reload}>
                                            重试
                                        </Button>
                                    </div>
                                )}
                                {members.data?.items.map((member) => {
                                    const id = member['account_id'];
                                    const isAwarded = awarded.data?.includes(id);
                                    const isSelected = chosen.some((item) => item['account_id'] === id);

                                    return (
                                        <label className="cert-badge-issuer-row" key={id}>
                                            <input
                                                type="checkbox"
                                                disabled={
                                                    !awarded.data ||
                                                    !!isAwarded ||
                                                    (!isSelected && chosen.length >= 500)
                                                }
                                                checked={isSelected && !isAwarded}
                                                onChange={(event) => {
                                                    const checked = event.currentTarget.checked;

                                                    select((previous) =>
                                                        checked
                                                            ? [...previous, member]
                                                            : previous.filter((item) => item['account_id'] !== id),
                                                    );
                                                }}
                                            />
                                            <span>
                                                {member['name']}
                                                <small>{member['username']}</small>
                                            </span>
                                            {isAwarded && <span className="cert-badge-issued">已获得</span>}
                                        </label>
                                    );
                                })}
                            </div>
                            <Pager offset={memberOffset} next={members.data?.next_offset} change={jumpMember} />
                            <div className="cert-badge-editor-field">
                                <label htmlFor="badge-award-reason">颁发原因</label>
                                <textarea
                                    id="badge-award-reason"
                                    value={reason}
                                    maxLength={2000}
                                    onChange={(event) => explain(event.target.value)}
                                />
                            </div>
                        </>
                    )}
                    {awardAction.message && confirm && <p role="status">{awardAction.message}</p>}
                </div>
            </Modal>
        </section>
    );
}

// @returns 包含徽章定义及独立颁发流水的管理页。
export function BadgePage() {
    const canWrite = useAdminSession().identity.write_capabilities?.['badge_write'] === true;
    const [revision, refresh] = useState(0);
    const [editing, edit] = useState<Badge | null>(null);
    const [tab, setTab] = useState('definitions');
    const [blocked, setBlocked] = useState(false);
    const [editorKey, resetEditor] = useState(0);
    const [filters, filter] = useState<CatalogFilters>({ q: '', type: '', status: '' });
    const [offset, jump] = useState(0);
    const [ledgerSearch, setLedgerSearch] = useState('');
    const [ledgerOffset, jumpLedger] = useState(0);
    const catalog = useRead<BadgeListing>('badges' + query(filters, offset), revision);
    const badgeTotal = catalog.data?.badge_total;
    const awardTotal = catalog.data?.award_total;
    const isCatalog = tab === 'definitions';

    function setFilter(key: keyof CatalogFilters, value: string) {
        filter((previous) => ({ ...previous, [key]: value }));
        jump(0);
    }

    function createBadge() {
        if (!canWrite) return setBlocked(true);
        setTab('definitions');
        resetEditor((value) => value + 1);
        edit({ ...blank });
    }

    return (
        <Panel
            title="徽章颁发"
            caption="MEMBER BADGES"
            actions={
                <Button
                    type="primary"
                    aria-disabled={!canWrite || undefined}
                    onBlur={() => setBlocked(false)}
                    aria-label="新建徽章（制作徽章）"
                    onClick={createBadge}
                >
                    新建徽章
                </Button>
            }
        >
            <Tabs
                className="cert-badge-tabs"
                activeKey={tab}
                onChange={setTab}
                tabBarExtraContent={{
                    left: (
                        <div className="zg-badge-tools">
                            {isCatalog && (
                                <Input
                                    allowClear
                                    prefix={<SearchOutlined />}
                                    placeholder="搜索徽章名称、介绍"
                                    value={filters.q}
                                    onChange={(event) => setFilter('q', event.target.value)}
                                />
                            )}
                            <small className="zg-badge-total" aria-label="徽章统计" role="status">
                                {blocked
                                    ? '当前会话未开放徽章管理'
                                    : badgeTotal != null && awardTotal != null
                                      ? badgeTotal + ' 枚徽章 · ' + awardTotal + ' 条颁发记录'
                                      : catalog.error || catalog.data
                                        ? '统计暂不可用'
                                        : '正在读取统计…'}
                            </small>
                            {isCatalog && (
                                <div className="cert-row">
                                    <label>
                                        类型
                                        <select
                                            value={filters.type}
                                            onChange={(e) => setFilter('type', e.target.value)}
                                        >
                                            <option value="">全部</option>
                                            {Object.entries(types).map(([k, v]) => (
                                                <option key={k} value={k}>
                                                    {v}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label>
                                        状态
                                        <select
                                            value={filters.status}
                                            onChange={(e) => setFilter('status', e.target.value)}
                                        >
                                            <option value="">全部</option>
                                            <option value="active">启用</option>
                                            <option value="disabled">停用</option>
                                        </select>
                                    </label>
                                </div>
                            )}
                        </div>
                    ),
                }}
                items={[
                    {
                        key: 'definitions',
                        label: '徽章管理',
                        children: (
                            <Definitions
                                key={editorKey}
                                editing={editing}
                                edit={edit}
                                revision={revision}
                                reload={() => refresh((n) => n + 1)}
                                filters={filters}

                                data={catalog}
                                offset={offset}
                                jump={jump}
                            />
                        ),
                    },
                    {
                        key: 'ledger',
                        label: (
                            <span>
                                颁发记录<span className="cert-sr-only">（颁发流水）</span>
                            </span>
                        ),
                        children: (
                            <Ledger
                                changeSearch={setLedgerSearch}
                                reset={() => setLedgerSearch('')}
                                revision={revision}
                                search={ledgerSearch}
                                offset={ledgerOffset}
                                jump={jumpLedger}
                            />
                        ),
                    },
                ]}
            />
        </Panel>
    );
}
