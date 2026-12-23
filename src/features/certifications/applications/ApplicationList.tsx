// 申请名单、审核弹窗及批量操作。
import { FilterChips } from '../../../shared/RosterControls';
import SearchChoice from '../../../shared/FilterSelect';
import { usePagedRows, choices } from '../../../shared/usePagedRows';
import { useAdminSession } from '../../auth/session';
import { ArrowLeftOutlined, CheckOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Modal, Tooltip } from 'antd';
import { useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Pagination } from '../../../shared/Pagination';
import { CERT, PAGE_SIZE, query, useAction, useRead, type Page } from '../data';
import { isReviewable, useApplicationDetail, useBatchCheck, type Application } from '../applicationDetail';
import { submitApplicationReview, type Decision } from '../applicationReview';
import { Status } from '../panels';
import { stages, statuses, type CertificateScope, rankOptions } from './model';
import { Evidence } from './ApplicationEvidence';
import { ApplicationDetail } from './ApplicationDetail';
import { Filter, FilterSelect } from './ApplicationFilters';

export function Applications({
    level,
    status,
    openCertificates,
    refreshTotals,
}: {
    refreshTotals: () => void;
    level: string;
    status: string;
    openCertificates: (scope?: CertificateScope) => void;
}) {
    const canReview = useAdminSession().identity.write_capabilities?.['certification_write'] === true;
    const [filters, setFilters] = useState({ q: '', school: '', level, stage: '', status });
    const [offset, setOffset] = useState(0);
    const [department, setDepartment] = useState('');
    const [revision, refresh] = useState(0);
    const reload = () => refresh((n) => n + 1);
    const directory = usePagedRows<{ account_id: string; department: string | null }>('members', revision);
    const departments = new Map(directory.rows?.map((m) => [m.account_id, m.department]));
    const sharedFirstPage = !department && query(filters, offset) === query({});
    const options = usePagedRows<Application>(sharedFirstPage ? null : CERT + 'applications', revision);
    const server = useRead<Page<Application> & { total: number }>(
        department ? null : CERT + 'applications' + query(filters, offset),
        revision,
    );
    // 复用无筛选首页，后续页仍按原分页规则读取。
    const remaining = usePagedRows<Application>(
        sharedFirstPage && server.data?.next_offset != null ? CERT + 'applications' : null,
        revision,
        false,
        sharedFirstPage ? server.data : undefined,
    );
    const source = !sharedFirstPage
        ? options
        : server.data?.next_offset != null
          ? remaining
          : { rows: server.data?.items, error: server.error };
    const searchParams = new URLSearchParams(query(filters));
    searchParams.delete('limit');
    searchParams.delete('offset');
    const subset = usePagedRows<Application>(department ? CERT + 'applications?' + searchParams : null, revision);
    const matched = directory.rows
        ? subset.rows?.filter((a) => departments.get(a.account_id) === department)
        : undefined;
    const list = department
        ? {
              error: subset.error || directory.error,
              data: matched ? { items: matched.slice(offset, offset + PAGE_SIZE), total: matched.length } : undefined,
          }
        : server;
    function filterDepartment(v: string) {
        setDepartment(v);
        setOffset(0);
        select([]);
    }
    const [params, setParams] = useSearchParams();
    const detailId = params.get('application') || '';
    function open(id: string) {
        const next = new URLSearchParams(params);

        if (id) next.set('application', id);
        else next.delete('application');
        setParams(next, { replace: !id });
    }

    const listed = list.data?.['items'].find((item) => item['application_id'] === detailId);
    const detail = useApplicationDetail(detailId, revision, listed);
    const [single, setSingle] = useState<Application>();
    const [chosen, select] = useState<Application[]>([]);
    const [batch, setBatch] = useState<Application[]>();
    const checkedRows = useBatchCheck(batch);
    const passedCount = checkedRows?.filter((row) => row['passed']).length ?? 0;
    const canSubmitBatch =
        canReview && !!batch?.length && checkedRows?.length === batch.length && passedCount === batch.length;
    const [decision, decide] = useState<Decision | ''>('');
    const [attempt, retry] = useState(0);
    const isCurrent = !!single && single['application_id'] === detailId;
    const evidence = useApplicationDetail(decision === 'approve' && isCurrent ? detailId : '', attempt, single, true);
    const canSubmitSingle =
        canReview &&
        isCurrent &&
        !!detail.data &&
        isReviewable(detail.data) &&
        (decision === 'return' || !!evidence.data);
    const [reason, explain] = useState('');
    const [isBatchReasonOpen, showBatchReason] = useState(false);
    const [field, chooseField] = useState('');
    const [instruction, describe] = useState('');
    const action = useAction();
    const [receipts, report] = useState<string[]>([]);
    const [reviewScope, setReviewScope] = useState(detailId);
    const [requiresReload, setRequiresReload] = useState(false);
    const isLocked = action.busy || requiresReload;
    const generation = useRef(0);

    // 路由离开后再返回同一申请也属于新一轮，迟到的回执只触发回读。
    useLayoutEffect(() => {
        generation.current += 1;
    }, [detailId]);

    // 前进、后退和查看前序申请均会绕过弹窗的取消事件，只保留列表筛选和勾选。
    if (reviewScope !== detailId) {
        setReviewScope(detailId);
        decide('');
        setSingle(undefined);
        setBatch(undefined);
        explain('');
        chooseField('');
        describe('');
        report([]);
        setRequiresReload(false);
        action.clearMessage();
    }

    function resetFilter(key: keyof typeof filters, value: string) {
        setFilters({ ...filters, [key]: value });
        setOffset(0);
        select([]);
    }

    function readLatest() {
        reload();
        refreshTotals();
    }

    async function submitReview() {
        if (requiresReload || !decision) return action.message;
        if (single ? !canSubmitSingle : !canSubmitBatch) throw new Error('请重新核对申请状态');
        const current = generation.current;
        const records = single ? [single] : (batch ?? []);
        const result = await submitApplicationReview({ records, decision, reason, field, instruction });

        if (generation.current !== current) {
            readLatest();
            return '';
        }

        if ('message' in result) {
            setRequiresReload(result['requiresReload']);
            return result['message'];
        }

        const rows = result['rows'];
        const succeeded = new Set(rows.filter((row) => 'status' in row).map((row) => row['id']));

        if (decision !== 'return') {
            report(rows.map((row) => row['id'] + ' · ' + ('error' in row ? row['error'] : statuses[row['status']])));
        }

        select((old) => old.filter((item) => !succeeded.has(item['application_id'])));
        decide('');
        setSingle(undefined);
        setBatch(undefined);
        readLatest();
        if (single && !succeeded.size) return '终审未提交，请核对回执和最新状态';
        return '已收到终审回执';
    }

    function start(value: Decision, item?: Application) {
        if (!canReview) return void action.run(async () => '当前会话未开放退回和终审');
        if (action.busy) return;
        setRequiresReload(false);
        action.clearMessage();
        report([]);
        setSingle(item);
        setBatch(item ? undefined : [...chosen]);
        decide(value);
        explain('');
        showBatchReason(false);
        chooseField('');
        describe('');
    }

    const eligible =
        !action.busy &&
        chosen.length > 0 &&
        chosen.length <= 50 &&
        !!list.data &&
        chosen.every((a) =>
            list.data?.items.some(
                (current) => current['application_id'] === a['application_id'] && isReviewable(current),
            ),
        );
    const displayed = list.data?.['items'] ?? [];
    const eligibleRows = displayed.filter(isReviewable);
    const selected = (a: Application) => chosen.some((item) => item['application_id'] === a['application_id']);
    const allSelected = eligibleRows.length > 0 && eligibleRows.every(selected);

    function closeReview() {
        if (action.busy) return;
        if (requiresReload) readLatest();
        setRequiresReload(false);
        decide('');
        setSingle(undefined);
        setBatch(undefined);
    }

    const batchModal = batch && (
        <Modal
            open={!!decision}
            centered
            width={450}
            className="cert-batch-modal"
            title={decision === 'reject' ? '核对批量驳回' : '核对最终认定'}
            maskClosable={false}
            keyboard={!action.busy}
            closable={!action.busy}
            onCancel={closeReview}
            cancelText="返回核对"
            cancelButtonProps={{ disabled: action.busy }}
            confirmLoading={action.busy}
            okText={decision === 'reject' ? '确认驳回' : '最终确认'}
            onOk={() => void action.run(submitReview)}
            okButtonProps={{
                disabled: isLocked || !canSubmitBatch || (decision === 'reject' && !reason.trim()),
            }}
        >
            <p role="status">
                {checkedRows
                    ? '已选 ' +
                      batch.length +
                      ' 条 · 可确认 ' +
                      passedCount +
                      ' 条 · 不符合 ' +
                      (checkedRows.length - passedCount) +
                      ' 条'
                    : '已选 ' + batch.length + ' 条 · 正在核对…'}
            </p>
            <ul className="cert-batch-rows">
                {batch.map((item, index) => {
                    const row = checkedRows?.[index];

                    return (
                        <li key={item['application_id']}>
                            <span>
                                {item['name'] || item['account_id']} · {item['school'] || '学校未提供'} ·{' '}
                                {item['level']}
                            </span>
                            <span data-failed={row?.['passed'] === false}>{row?.['message'] ?? '核对中…'}</span>
                        </li>
                    );
                })}
            </ul>
            <p className="cert-batch-note">存在无法核对或不符合的申请时，整批不提交。请返回调整选择并重新核对。</p>
            {decision === 'approve' && (
                <button
                    type="button"
                    className="cert-batch-reason-toggle"
                    aria-expanded={isBatchReasonOpen}
                    aria-controls="cert-batch-optional-reason"
                    onClick={() => showBatchReason((open) => !open)}
                >
                    {isBatchReasonOpen ? '收起审核理由（选填）' : '填写审核理由（选填）'}
                </button>
            )}
            <div id="cert-batch-optional-reason" hidden={decision === 'approve' && !isBatchReasonOpen}>
                <label className="cert-batch-reason">
                    {decision === 'reject' ? '审核理由' : '审核理由（选填）'}
                    <textarea
                        required={decision === 'reject'}
                        value={reason}
                        disabled={isLocked}
                        maxLength={1000}
                        onChange={(event) => explain(event.target.value)}
                    />
                </label>
            </div>
            {action.message && <p role="status">{action.message}</p>}
        </Modal>
    );

    const reviewModal = batch ? (
        batchModal
    ) : (
        <Modal
            open={!!decision && isCurrent}
            title="核对终审操作"
            keyboard={!action.busy}
            closable={!action.busy}
            cancelButtonProps={{ disabled: action.busy }}
            onCancel={closeReview}
            confirmLoading={action.busy}
            okText="确认提交"
            onOk={() => void action.run(submitReview)}
            okButtonProps={{
                disabled:
                    isLocked ||
                    !canSubmitSingle ||
                    (decision === 'return' && (!field || !instruction.trim() || !reason.trim())),
            }}
        >
            <p>{decision === 'return' ? single?.['name'] : single && single['name'] + ' · ' + single['level']}</p>
            {decision === 'approve' && single && (
                <Evidence item={single} result={evidence} retry={() => retry((n) => n + 1)} />
            )}
            {decision === 'return' && (
                <>
                    <label>
                        补充项
                        <select disabled={isLocked} value={field} onChange={(e) => chooseField(e.target.value)}>
                            <option value="">请选择</option>
                            <option value="report">作业报告</option>
                            <option value="course">课程证明</option>
                        </select>
                    </label>
                    <label>
                        补充要求
                        <input
                            disabled={isLocked}
                            maxLength={1000}
                            value={instruction}
                            onChange={(e) => describe(e.target.value)}
                        />
                    </label>
                </>
            )}
            <label>
                审核理由
                <textarea
                    disabled={isLocked}
                    value={reason}
                    maxLength={1000}
                    onChange={(e) => explain(e.target.value)}
                />
            </label>
            <p role="status">{action.message}</p>
        </Modal>
    );

    if (detailId) {
        const record = detail.data;
        return (
            <section className="cert-detail" aria-label="认定申请详情">
                <div className="cert-row cert-detail-actions">
                    <Button
                        data-admin-back=""
                        aria-label="返回申请列表"
                        icon={<ArrowLeftOutlined />}
                        disabled={action.busy}
                        onClick={() => open('')}
                    >
                        返回申请列表
                    </Button>
                    <Button
                        aria-disabled={!canReview || undefined}
                        disabled={!record || !isReviewable(record) || action.busy}
                        onClick={() => record && start('return', record)}
                    >
                        退回补充
                    </Button>
                    <Button
                        type="primary"
                        icon={<CheckOutlined />}
                        aria-disabled={!canReview || undefined}
                        disabled={!record || !isReviewable(record) || action.busy}
                        onClick={() => record && start('approve', record)}
                    >
                        最终审核
                    </Button>
                </div>
                {!decision && action.message && <p role="status">{action.message}</p>}
                {!decision && receipts.map((row) => <p key={row}>{row}</p>)}
                <Status ready={!!record} error={detail.error} refresh={reload} />
                {record && <ApplicationDetail record={record} open={open} />}
                {reviewModal}
            </section>
        );
    }

    return (
        <section className="cert-application-list roster-panel" aria-labelledby="cert-application-heading">
            <div className="cert-application-toolbar roster-toolbar">
                <Input
                    allowClear
                    aria-label="搜索认定申请"
                    prefix={<SearchOutlined />}
                    maxLength={256}
                    value={filters['q']}
                    onChange={(event) => resetFilter('q', event.target.value)}
                    placeholder="搜索姓名、账号"
                />
                <div className="cert-row">
                    <span>
                        筛选结果 <strong>{list.data?.['total'] ?? '—'}</strong> 条
                    </span>
                    <Button
                        size="small"
                        disabled={!Object.values(filters).some(Boolean) && !department}
                        onClick={() => {
                            setFilters({ q: '', school: '', level: '', stage: '', status: '' });
                            setDepartment('');
                            setOffset(0);
                            select([]);
                            if (params.has('level') || params.has('status')) {
                                const next = new URLSearchParams(params);

                                next.delete('level');
                                next.delete('status');
                                setParams(next, { replace: true });
                            }
                        }}
                    >
                        清空筛选
                    </Button>
                </div>
                <div className="cert-row">
                    <span>已选 {chosen.length} 条</span>
                    <Button
                        size="small"
                        type="primary"
                        disabled={!eligible}
                        aria-disabled={!canReview || undefined}
                        onClick={() => start('approve')}
                    >
                        批量确认
                    </Button>
                    <Tooltip title="在证书管理中选择已签发证书后导出 ZIP">
                        <Button size="small" onClick={() => openCertificates()}>
                            批量导出证书
                        </Button>
                    </Tooltip>
                    {chosen.length > 0 && (
                        <Button
                            data-admin-remove
                            size="small"
                            type="text"
                            danger
                            disabled={!eligible}
                            onClick={() => start('reject')}
                        >
                            核对驳回
                        </Button>
                    )}
                </div>
            </div>
            <FilterChips
                items={[
                    ['搜索', filters.q, () => resetFilter('q', '')],
                    ['学校', filters.school, () => resetFilter('school', '')],
                    ['所属部门', department, () => filterDepartment('')],
                    ['等级', filters.level, () => resetFilter('level', '')],
                    ['审核结果', statuses[filters.status], () => resetFilter('status', '')],
                    ['审核阶段', stages[filters.stage], () => resetFilter('stage', '')],
                ]}
            />
            <div className="cert-table-wrap">
                <table className="roster-table">
                    <thead>
                        <tr>
                            <th scope="col">
                                <input
                                    type="checkbox"
                                    aria-label="选择本页可终审申请"
                                    disabled={!eligibleRows.length}
                                    checked={allSelected}
                                    ref={(input) => {
                                        if (input) input.indeterminate = !allSelected && eligibleRows.some(selected);
                                    }}
                                    onChange={(e) => select(e.target.checked ? eligibleRows : [])}
                                />
                            </th>
                            <th scope="col">学员／账号</th>
                            <th scope="col">
                                学校{' '}
                                <Filter name="学校" active={!!filters['school']}>
                                    <SearchChoice
                                        label="学校"
                                        value={filters.school}
                                        options={choices(source.rows?.map((a) => a.school) ?? [])}
                                        change={(v) => resetFilter('school', v)}
                                        loading={!source.rows && !source.error}
                                    />
                                    {source.error}
                                </Filter>
                            </th>
                            <th scope="col">
                                等级{' '}
                                <Filter name="等级" active={!!filters['level']}>
                                    <FilterSelect
                                        name="等级"
                                        value={filters['level']}
                                        options={rankOptions}
                                        change={(value) => resetFilter('level', value)}
                                    />
                                </Filter>
                            </th>
                            <th scope="col">
                                所属部门{' '}
                                <Filter name="所属部门" active={!!department}>
                                    {directory.error || (
                                        <SearchChoice
                                            label="所属部门"
                                            value={department}
                                            loading={!directory.rows}
                                            options={choices(directory.rows?.map((m) => m.department) ?? [])}
                                            change={filterDepartment}
                                        />
                                    )}
                                </Filter>
                            </th>
                            <th scope="col">
                                审核结果{' '}
                                <Filter name="审核结果" active={!!(filters['status'] || filters['stage'])}>
                                    <div className="cert-filter-stack">
                                        <FilterSelect
                                            name="审核结果"
                                            value={filters['status']}
                                            options={statuses}
                                            change={(value) => resetFilter('status', value)}
                                        />
                                        <FilterSelect
                                            name="审核阶段"
                                            value={filters['stage']}
                                            options={stages}
                                            change={(value) => resetFilter('stage', value)}
                                        />
                                    </div>
                                </Filter>
                            </th>
                            <th scope="col">审核人</th>
                            <th scope="col">提交时间</th>
                            <th scope="col">状态</th>
                            <th scope="col">操作</th>
                        </tr>
                    </thead>
                    <tbody>
                        {displayed.map((a) => (
                            <tr key={a['application_id']}>
                                <td>
                                    <input
                                        type="checkbox"
                                        aria-label={'选择申请 ' + a['application_id']}
                                        disabled={!isReviewable(a)}
                                        checked={selected(a)}
                                        onChange={(e) =>
                                            select(
                                                e.target.checked
                                                    ? [...chosen, a]
                                                    : chosen.filter(
                                                          (item) => item['application_id'] !== a['application_id'],
                                                      ),
                                            )
                                        }
                                    />
                                </td>
                                <td>
                                    <div className="cert-application-person roster-identity">
                                        <span aria-hidden="true">{(a['name'] || a['account_id']).slice(-2)}</span>
                                        <div>
                                            {a['name'] || '姓名未提供'}
                                            <small>{a['username'] || a['account_id']}</small>
                                        </div>
                                    </div>
                                </td>
                                <td>{a['school'] || '未提供'}</td>
                                <td>
                                    <strong>{a['level']}</strong>
                                </td>
                                <td>{departments.get(a.account_id) || '未提供'}</td>
                                <td>
                                    {a['status'] === 'minister_approved' ? (
                                        <span className="cert-application-tag" data-tone="success">
                                            初审通过
                                        </span>
                                    ) : (
                                        stages[a['stage']] || '未提供'
                                    )}
                                </td>
                                <td>{a['reviewer_name'] || '—'}</td>
                                <td>
                                    {a['submitted_at_ms'] == null
                                        ? '未提供'
                                        : new Date(a['submitted_at_ms']).toLocaleDateString('sv-SE')}
                                </td>
                                <td>
                                    <span className="cert-application-tag" data-tone={a['status']}>
                                        {isReviewable(a) ? '待管理员终审' : statuses[a['status']] || a['status']}
                                    </span>
                                </td>
                                <td>
                                    <div className="cert-application-actions roster-actions">
                                        <Button type="link" size="small" onClick={() => open(a['application_id'])}>
                                            查看申请
                                        </Button>
                                        <Tooltip title={a['status'] === 'passed' ? undefined : '已获证后可查看证书'}>
                                            <span>
                                                <Button
                                                    type="link"
                                                    size="small"
                                                    disabled={a['status'] !== 'passed'}
                                                    onClick={() => {
                                                        openCertificates({
                                                            account: a['account_id'],
                                                            level: a['level'],
                                                        });
                                                    }}
                                                >
                                                    查看证书
                                                </Button>
                                            </span>
                                        </Tooltip>
                                    </div>
                                </td>
                            </tr>
                        ))}
                        {!displayed.length && (
                            <tr>
                                <td colSpan={10} className="cert-application-empty">
                                    <Status ready={!!list.data} error={list.error} empty refresh={reload} />
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
            {list.data && (
                <footer className="cert-application-footer">
                    <Pagination
                        page={offset / PAGE_SIZE + 1}
                        totalPages={Math.min(50_001, Math.ceil(list.data['total'] / PAGE_SIZE))}
                        label="认定申请分页"
                        onChange={(page) => {
                            setOffset((page - 1) * PAGE_SIZE);
                            select([]);
                        }}
                    />
                </footer>
            )}
            {receipts.length > 0 && <Button onClick={reload}>重新读取申请状态</Button>}
            <p role="status">{action.message}</p>
            {receipts.map((row) => (
                <div key={row}>{row}</div>
            ))}
            {reviewModal}
        </section>
    );
}
