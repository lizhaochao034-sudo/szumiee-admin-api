// 从表格粘贴或 TSV 文件读取文本名单，预览后按相同幂等键确认开户。
import { Alert, Button, Checkbox, Input, Modal, Radio, Select } from 'antd';
import { ArrowLeftOutlined, FileTextOutlined, TeamOutlined, UploadOutlined } from '@ant-design/icons';
import { useEffect, useRef, useState } from 'react';
import './member-import.css';
import { requestAccount } from './accountRequests';
import { useAdminSession } from './session';
import { readMemberWorkbook } from './memberWorkbook';

const IMPORT_FIELDS = ['name', 'school', 'major', 'grade', 'student_number', 'username'];
const ISSUE_LABELS: Readonly<Partial<Record<string, string>>> = {
    duplicate_username: '登录名在名单内重复',
    existing_username: '登录名已存在',
    duplicate_student_number: '学号在名单内重复',
    existing_student_number: '学号已存在',
    invalid_field: '内容为空或格式无效',
};
const TEMPLATE_VALUES = ['示例姓名', '示例院校', '示例专业', '2026级', '0001', 'demo01'];

type RowIssue = { field: string; code: string; message?: string };
type Preview = {
    preview_id: string;
    can_confirm: boolean;
    valid: boolean;
    items: {
        row_number: number;
        username: string | null;
        issues: RowIssue[];
    }[];
};
type Receipt = { items: { row_number: number; username: string; initial_password?: string | null }[] };
type CampYears = { years: number[] };

function describeIssue(issue: RowIssue) {
    return issue['message'] || ISSUE_LABELS[issue['code']] || '记录校验失败，请核对输入';
}

// @param props 关闭结果和刷新成员名单。
// @returns 三步开户内容页和最终确认弹窗。
export function MemberImport({ close, refresh }: { close: () => void; refresh: () => void }) {
    const { identity } = useAdminSession();
    const fileInput = useRef<HTMLInputElement>(null);
    const [source, setSource] = useState('');
    const [filename, setFilename] = useState('');
    const [isTemplateOpen, setTemplateOpen] = useState(false);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [key, setKey] = useState('');
    const [receipt, setReceipt] = useState<Receipt | null>(null);
    const [review, setReview] = useState(false);
    const [skipConfirmed, setSkipConfirmed] = useState(false);
    const [rows, setRows] = useState<string[][]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [mode, setMode] = useState<'single' | 'batch'>('batch');
    const [affiliation, setAffiliation] = useState<'association' | 'camp'>('association');
    const [campYear, setCampYear] = useState<number>();
    const [campYears, setCampYears] = useState<number[]>([]);
    const [single, setSingle] = useState({
        name: '',
        school: '',
        major: '',
        grade: '',
        student_number: '',
        username: '',
    });

    useEffect(() => {
        const controller = new AbortController();
        void requestAccount<CampYears>('seating/camps', 'GET', undefined, controller.signal)
            .then((result) => setCampYears(result.years))
            .catch(() => setCampYears([]));
        return () => controller.abort();
    }, []);

    function changeSource(value: string) {
        setSource(value);
        setPreview(null);
        setError('');
        setKey('');
    }

    async function readRosterFile(file: File) {
        if (!/\.(xlsx|tsv|txt)$/i.test(file.name) || file.size > 1024 * 1024) {
            setError('请选择不超过 1 MiB 的 Excel、TSV 或 TXT 名单文件');
            return;
        }

        setBusy(true);
        setError('');
        try {
            const contents = /\.xlsx$/i.test(file.name)
                ? (await readMemberWorkbook(file)).map((row) => row.join('\t')).join('\n')
                : new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());

            if (!contents.trim()) {
                setError('名单文件为空');
                return;
            }

            changeSource(contents);
            setFilename(file.name);
        } catch {
            setError('无法读取名单文件，请确认文件为 UTF-8 编码');
        } finally {
            setBusy(false);
        }
    }

    async function sendRows(confirm: boolean) {
        if (busy || (confirm && (!preview?.can_confirm || (!preview.valid && !skipConfirmed)))) return;
        if (affiliation === 'camp' && !campYear) {
            setError('请选择训练营年份。');
            return;
        }
        if (confirm && identity.write_capabilities?.['member_account_import'] !== true) {
            setError('当前预览不可开户，请核对错误或开户开关');
            return;
        }

        setBusy(true);
        setError('');
        try {
            if (confirm && preview?.can_confirm) {
                const created = await requestAccount<Receipt>('member-account-imports/confirm', 'POST', {
                    preview_id: preview.preview_id,
                    idempotency_key: key,
                    ...(!preview.valid ? { skip_invalid: true } : {}),
                });
                setReceipt(created);
                setReview(false);
                refresh();
            } else {
                setPreview(null);
                const lines = source
                    .replace(/^\uFEFF/, '')
                    .split(/\r?\n/)
                    .filter((line) => line.trim());
                if (!lines.length || lines.length > 100) throw new Error('每次须预览 1 至 100 行名单');
                const nextRows = lines.map((line, index) => {
                    const cells = line.split('\t').map((cell) => cell.trim());
                    if (cells.length < 5 || cells.length > 6) throw new Error('第 ' + (index + 1) + ' 行列数不符');
                    return cells;
                });
                setRows(nextRows);
                const rows = nextRows.map((cells) => {
                    const [name, school, major, grade, student_number, username] = cells;
                    return { name, school, major, grade, student_number, ...(username ? { username } : {}) };
                });
                setPreview(
                    await requestAccount<Preview>('member-account-imports/preview', 'POST', {
                        rows,
                        affiliation,
                        ...(affiliation === 'camp' ? { camp_year: campYear } : {}),
                    }),
                );
                setKey(crypto.randomUUID());
            }
        } catch (reason) {
            setError(String(reason));
        } finally {
            setBusy(false);
        }
    }

    const step = receipt ? 2 : rows.length ? 1 : 0;
    const labels = ['姓名', '院校', '专业', '年级', '学号', '登录名（选填）'];
    const accepted = preview?.items.filter((item) => !item.issues.length) ?? [];
    const skipped = preview?.items.filter((item) => item.issues.length) ?? [];
    const passed = accepted.length;
    const pending = rows.length - passed - skipped.length;
    async function previewRows(nextRows: string[][]) {
        setRows(nextRows);
        setBusy(true);
        setError('');
        try {
            const mapped = nextRows.map((cells) => {
                const [name, school, major, grade, student_number, username] = cells;
                return { name, school, major, grade, student_number, ...(username ? { username } : {}) };
            });
            setPreview(
                await requestAccount<Preview>('member-account-imports/preview', 'POST', {
                    rows: mapped,
                    affiliation,
                    ...(affiliation === 'camp' ? { camp_year: campYear } : {}),
                }),
            );
            setKey(crypto.randomUUID());
        } catch (reason) {
            setError(String(reason));
        } finally {
            setBusy(false);
        }
    }
    const updateRows = (next: string[][]) => {
        setFilename('');
        setRows(next);
        changeSource(next.map((row) => row.join('\t')).join('\n'));
    };

    return (
        <section className="member-import">
            <header className="member-import-header">
                <div>
                    <p>CREATE ACCOUNTS</p>
                    <h1>生成账号</h1>
                </div>
                <Button data-admin-back="" disabled={busy} onClick={close}>
                    <ArrowLeftOutlined /> 返回协会成员管理
                </Button>
            </header>
            <div className="member-import-card">
                <ol className="member-import-steps">
                    {['导入成员名单', '预览与校验', '生成结果'].map((label, index) => (
                        <li key={label} aria-current={step === index ? 'step' : undefined}>
                            <span data-reached={index <= step}>{index + 1}</span>
                            {label}
                        </li>
                    ))}
                </ol>
                <div className="member-import-body">
                    {error && !review && <Alert type="error" showIcon title={error} />}
                    {!receipt && (
                        <div className="member-import-options">
                            <Radio.Group
                                aria-label="成员归属"
                                disabled={rows.length > 0 || busy}
                                value={affiliation}
                                onChange={(event) => {
                                    setAffiliation(event.target.value);
                                    setPreview(null);
                                }}
                                options={[
                                    { label: '深大协会成员', value: 'association' },
                                    { label: '卓工训练营成员', value: 'camp' },
                                ]}
                            />
                            {affiliation === 'camp' && (
                                <Select
                                    aria-label="所属训练营年份"
                                    disabled={rows.length > 0 || busy}
                                    placeholder="选择训练营年份"
                                    value={campYear}
                                    onChange={setCampYear}
                                    options={campYears.map((year) => ({ value: year, label: year + ' 年卓工训练营' }))}
                                />
                            )}
                            <Radio.Group
                                optionType="button"
                                buttonStyle="solid"
                                disabled={rows.length > 0 || busy}
                                value={mode}
                                onChange={(event) => {
                                    setMode(event.target.value);
                                    setRows([]);
                                    setPreview(null);
                                }}
                                options={[
                                    { label: '单人生成', value: 'single' },
                                    { label: '批量导入', value: 'batch' },
                                ]}
                            />
                        </div>
                    )}
                    {step === 0 && (
                        <div className="member-import-source">
                            {mode === 'single' ? (
                                <div className="member-import-single">
                                    {(['name', 'school', 'major', 'grade', 'student_number', 'username'] as const).map(
                                        (field, index) => (
                                            <label key={field}>
                                                {
                                                    [
                                                        '姓名 *',
                                                        '院校 *',
                                                        '专业 *',
                                                        '年级 *',
                                                        '学号 *',
                                                        '登录名（选填）',
                                                    ][index]
                                                }
                                                <Input
                                                    aria-label={
                                                        ['姓名', '院校', '专业', '年级', '学号', '登录名'][index]
                                                    }
                                                    value={single[field]}
                                                    onChange={(event) =>
                                                        setSingle({ ...single, [field]: event.target.value })
                                                    }
                                                />
                                            </label>
                                        ),
                                    )}
                                    <Button
                                        type="primary"
                                        disabled={
                                            busy ||
                                            !single.name ||
                                            !single.school ||
                                            !single.major ||
                                            !single.grade ||
                                            !single.student_number ||
                                            (affiliation === 'camp' && !campYear)
                                        }
                                        onClick={() =>
                                            void previewRows([
                                                [
                                                    single.name,
                                                    single.school,
                                                    single.major,
                                                    single.grade,
                                                    single.student_number,
                                                    single.username,
                                                ],
                                            ])
                                        }
                                    >
                                        预览并校验
                                    </Button>
                                </div>
                            ) : (
                                <>
                                    <p className="member-import-summary">
                                        名单需包含姓名、院校、专业、年级和学号。登录名可选填。
                                    </p>
                                    <div className="member-import-upload">
                                        <div className="member-import-upload-icon" aria-hidden="true">
                                            <UploadOutlined />
                                        </div>
                                        <h2>导入新成员名单</h2>
                                        <p>支持 Excel（.xlsx）、UTF-8 TSV 或 TXT 文件，最大 1 MiB。</p>
                                        <input
                                            ref={fileInput}
                                            type="file"
                                            hidden
                                            aria-label="选择名单文件"
                                            accept=".xlsx,.tsv,.txt"
                                            disabled={busy}
                                            onChange={(event) => {
                                                const file = event.currentTarget.files?.[0];

                                                event.currentTarget.value = '';
                                                if (file) void readRosterFile(file);
                                            }}
                                        />
                                        <Button
                                            type="primary"
                                            icon={<UploadOutlined />}
                                            disabled={busy}
                                            onClick={() => fileInput.current?.click()}
                                        >
                                            选择文件
                                        </Button>
                                        <Button
                                            icon={<FileTextOutlined />}
                                            disabled={busy}
                                            onClick={() => setTemplateOpen(true)}
                                        >
                                            查看名单模板
                                        </Button>
                                        {filename && <p role="status">已读取 {filename}</p>}
                                    </div>
                                    <label className="member-import-paste">
                                        也可以粘贴不含标题行的表格数据
                                        <Input.TextArea
                                            aria-label="开户名单"
                                            rows={3}
                                            value={source}
                                            disabled={busy}
                                            onChange={(event) => {
                                                setFilename('');
                                                changeSource(event.target.value);
                                            }}
                                        />
                                    </label>
                                    <div className="member-import-settings">
                                        <p>
                                            <strong>初始密码</strong>
                                            <br />
                                            系统为每个账号生成，随开户回执展示。
                                        </p>
                                        <p>
                                            <strong>导入后成员状态</strong>
                                            <br />
                                            正常培训
                                        </p>
                                    </div>
                                    <Button
                                        type="primary"
                                        disabled={!source.trim() || busy}
                                        onClick={() => sendRows(false)}
                                    >
                                        预览名单
                                    </Button>
                                </>
                            )}
                        </div>
                    )}
                    {step === 1 && (
                        <>
                            <div className="member-import-summary member-import-validation">
                                <div className="member-import-upload-icon" aria-hidden="true">
                                    <TeamOutlined />
                                </div>
                                <div>
                                    <strong>名单预览与校验</strong>
                                    <p role="status">
                                        共 {rows.length} 行，通过 {passed} 行 · 异常 {skipped.length} 行 · 待校验{' '}
                                        {pending} 行
                                    </p>
                                </div>
                            </div>
                            <p>可修改或移除记录，修改后需重新校验。确认后仅提交通过校验的记录。</p>
                            <div className="member-import-table">
                                <table>
                                    <thead>
                                        <tr>
                                            {labels.map((label) => (
                                                <th key={label}>{label}</th>
                                            ))}
                                            <th>校验结果</th>
                                            <th>操作</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rows.map((row, index) => {
                                            const item = preview?.items.find((entry) => entry.row_number === index + 1);

                                            return (
                                                <tr key={index}>
                                                    {labels.map((label, column) => {
                                                        const issues = item?.issues.filter(
                                                            (issue) => issue['field'] === IMPORT_FIELDS[column],
                                                        );
                                                        const errorId = issues?.length
                                                            ? 'member-import-' + index + '-' + column
                                                            : undefined;

                                                        return (
                                                            <td key={label}>
                                                                <Input
                                                                    aria-label={'第 ' + (index + 1) + ' 行' + label}
                                                                    aria-invalid={errorId ? true : undefined}
                                                                    aria-describedby={errorId}
                                                                    status={errorId ? 'error' : undefined}
                                                                    value={row[column] ?? ''}
                                                                    disabled={busy}
                                                                    placeholder={
                                                                        column === 5
                                                                            ? (item?.username ?? undefined)
                                                                            : undefined
                                                                    }
                                                                    onChange={(event) =>
                                                                        updateRows(
                                                                            rows.map((value, position) =>
                                                                                position === index
                                                                                    ? labels.map((_, cell) =>
                                                                                          cell === column
                                                                                              ? event.target.value
                                                                                              : (value[cell] ?? ''),
                                                                                      )
                                                                                    : value,
                                                                            ),
                                                                        )
                                                                    }
                                                                />
                                                                {errorId && (
                                                                    <small
                                                                        id={errorId}
                                                                        className="member-import-field-error"
                                                                    >
                                                                        {issues?.map(describeIssue).join('，')}
                                                                    </small>
                                                                )}
                                                            </td>
                                                        );
                                                    })}
                                                    <td>
                                                        <span
                                                            className="member-import-row-status"
                                                            data-state={
                                                                !item
                                                                    ? 'pending'
                                                                    : item.issues.length
                                                                      ? 'error'
                                                                      : 'ready'
                                                            }
                                                        >
                                                            {!item
                                                                ? '待校验'
                                                                : item.issues.length
                                                                  ? '请修改后重新校验'
                                                                  : '可生成'}
                                                        </span>
                                                        {item?.issues
                                                            .filter((issue) => !IMPORT_FIELDS.includes(issue['field']))
                                                            .map((issue, position) => (
                                                                <small
                                                                    className="member-import-field-error"
                                                                    key={position}
                                                                >
                                                                    {describeIssue(issue)}
                                                                </small>
                                                            ))}
                                                    </td>
                                                    <td>
                                                        <Button
                                                            data-admin-remove
                                                            disabled={busy}
                                                            onClick={() =>
                                                                updateRows(rows.filter((_, i) => i !== index))
                                                            }
                                                        >
                                                            移除
                                                        </Button>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                            {preview && !preview.can_confirm && (
                                <Alert type="warning" showIcon title="当前预览不可开户，请核对错误或开户开关" />
                            )}
                            <div className="member-import-actions">
                                <Button
                                    disabled={busy}
                                    onClick={() => {
                                        setRows([]);
                                        setError('');
                                    }}
                                >
                                    上一步
                                </Button>
                                <Button disabled={busy} onClick={() => sendRows(false)}>
                                    重新校验
                                </Button>
                                <Button
                                    type="primary"
                                    disabled={!preview?.can_confirm || !passed || busy}
                                    onClick={() => {
                                        setSkipConfirmed(false);
                                        setReview(true);
                                    }}
                                >
                                    确认开户
                                </Button>
                            </div>
                        </>
                    )}
                    {receipt && (
                        <>
                            <div className="member-import-summary">
                                <strong>开户回执 · 已生成 {receipt.items.length} 个账号</strong>
                                <p>初始口令仅随首次回执显示，请私下交付。</p>
                            </div>
                            <div className="member-import-table">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>预览行号</th>
                                            <th>登录名</th>
                                            <th>生成结果</th>
                                            <th>初始口令</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {receipt.items.map((item) => (
                                            <tr key={item.username}>
                                                <td>{item['row_number']}</td>
                                                <td>{item['username']}</td>
                                                <td>已创建</td>
                                                <td>{item['initial_password'] || '仅首次回执提供'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {skipped.length > 0 && (
                                <>
                                    <Alert type="info" showIcon title={`本批跳过 ${skipped.length} 行，可继续修正。`} />
                                    <Button
                                        onClick={() => {
                                            updateRows(skipped.map((item) => rows[item.row_number - 1]));
                                            setReceipt(null);
                                        }}
                                    >
                                        修正跳过的行
                                    </Button>
                                </>
                            )}
                            <Button type="primary" onClick={close}>
                                完成并返回
                            </Button>
                        </>
                    )}
                </div>
            </div>
            {isTemplateOpen && (
                <Modal
                    open
                    centered
                    title="名单模板"
                    onCancel={() => setTemplateOpen(false)}
                    footer={[
                        <Button key="close" onClick={() => setTemplateOpen(false)}>
                            关闭
                        </Button>,
                        <Button
                            key="download"
                            className="admin-primary-gradient"
                            type="primary"
                            download="成员名单模板.tsv"
                            href={
                                'data:text/tab-separated-values;charset=utf-8,' +
                                encodeURIComponent(TEMPLATE_VALUES.join('\t') + '\n')
                            }
                        >
                            下载名单模板
                        </Button>,
                        <Button key="xlsx" href="/member-template.xlsx" download="成员名单模板.xlsx">
                            下载 Excel 模板
                        </Button>,
                    ]}
                >
                    <p>按下列顺序填写，每行一人，使用制表符分隔。不需要标题行。</p>
                    <div className="member-import-table">
                        <table>
                            <thead>
                                <tr>
                                    {labels.map((label) => (
                                        <th key={label}>{label}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                <tr>
                                    {TEMPLATE_VALUES.map((value) => (
                                        <td key={value}>{value}</td>
                                    ))}
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </Modal>
            )}
            {review && (
                <Modal
                    open
                    centered
                    width={720}
                    title="核对账号生成名单"
                    okText={'确认生成 ' + passed + ' 个账号'}
                    cancelText="返回修改"
                    confirmLoading={busy}
                    closable={!busy}
                    keyboard={!busy}
                    mask={{ closable: false }}
                    cancelButtonProps={{ disabled: busy }}
                    okButtonProps={{ disabled: !!skipped.length && !skipConfirmed }}
                    onCancel={() => setReview(false)}
                    onOk={() => sendRows(true)}
                >
                    <p>
                        本次将生成 {passed} 个成员账号，跳过 {skipped.length} 行。
                    </p>
                    <div className="member-import-table member-import-review">
                        <table aria-label="待生成账号">
                            <thead>
                                <tr>
                                    <th>学号</th>
                                    <th>姓名</th>
                                    <th>年级</th>
                                    <th>登录名</th>
                                    <th>结果</th>
                                </tr>
                            </thead>
                            <tbody>
                                {accepted.map((item) => {
                                    const row = rows[item['row_number'] - 1];

                                    return (
                                        <tr key={item['row_number']}>
                                            <td>{row?.[4]}</td>
                                            <td>{row?.[0]}</td>
                                            <td>{row?.[3]}</td>
                                            <td>{item['username']}</td>
                                            <td>
                                                <span className="member-import-row-status" data-state="ready">
                                                    待生成
                                                </span>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {skipped.length > 0 && (
                        <section className="member-import-skipped" aria-labelledby="member-import-skipped">
                            <h3 id="member-import-skipped">本次跳过</h3>
                            <ul className="member-import-review">
                                {skipped.map((item) => {
                                    const row = rows[item['row_number'] - 1];

                                    return (
                                        <li key={item['row_number']}>
                                            第 {item['row_number']} 行 · {row?.[0] || '未填写姓名'} · 学号{' '}
                                            {row?.[4] || '未填写'} ·{item['issues'].map(describeIssue).join('，')}
                                        </li>
                                    );
                                })}
                            </ul>
                            <Checkbox
                                checked={skipConfirmed}
                                disabled={busy}
                                onChange={(event) => setSkipConfirmed(event.target.checked)}
                            >
                                确认跳过异常行，仅生成通过校验的账号
                            </Checkbox>
                        </section>
                    )}
                    {error && <Alert type="error" showIcon title={error} />}
                </Modal>
            )}
        </section>
    );
}
