import { ColumnFilter, FilterChips } from '../../shared/RosterControls';
import { readFileContent } from '../../shared/http/fileContent';
import { usePagedRows, choices } from '../../shared/usePagedRows';
import { Pagination } from '../../shared/Pagination';
import { downloadLibraryFile, type LibraryFile } from '../engagement/libraryFiles';
import { request } from './data';
import { SearchOutlined } from '@ant-design/icons';
// 管理已签发证书的真实 ZIP 导出。
import { useAdminSession } from '../auth/session';
import { Button, Input, Modal, Select, Segmented, Tag, Empty } from 'antd';
import { useState, useEffect } from 'react';
import { fetchCertificateArchive } from './certificateArchive';
import { CERT, LEVELS, useAction } from './data';

type Certificate = {
    certificate_id: string;
    account_id: string;
    name: string | null;
    level: string;
    school: string | null;
    approved_at_ms: number | null;
};

// @param initialAccount 从申请打开时预填的学员账号。
// @param initialLevel 从申请打开时预填的证书等级。
// @returns 可按账号和等级分页勾选的证书清单。
export function Certificates({
    initialAccount = '',
    initialLevel = '',
}: {
    initialAccount?: string;
    initialLevel?: string;
}) {
    const canExport = useAdminSession().identity.write_capabilities?.['certificate_export'] === true;
    const [account, setAccount] = useState(initialAccount);
    const [view, switchView] = useState(initialAccount || initialLevel ? '颁发记录' : '证书模板');
    const [year, setYear] = useState('');
    const [level, setLevel] = useState(initialLevel);
    const [offset, jump] = useState(0);
    const [ids, choose] = useState<string[]>([]);
    const files = usePagedRows<LibraryFile>(view === '证书模板' ? 'library/files?purpose=template' : null);
    const certs = usePagedRows<Certificate>(view === '颁发记录' ? CERT + 'certificates' : null);
    const users = usePagedRows<{ username: string; account_id: string }>(view === '颁发记录' ? 'members' : null);
    const accounts = new Map(users.rows?.map((m) => [m.account_id, m.username]));
    const templates = (files.rows ?? [])
        .filter((f) => f.purpose === 'template' && f.filename.toLowerCase().endsWith('.pdf'))
        .map((file) => {
            const tag = file.description?.match(/^\[工程师认[定证] (\d{4}) (初阶|中阶|高阶|卓越) V(\d+)\]/);
            return { file, year: tag?.[1] ?? '', rank: tag?.[2] ?? '', edition: tag?.[3] ?? '' };
        })
        .sort((a, b) => b.year.localeCompare(a.year) || Number(b.edition) - Number(a.edition));
    const isTemplate = view === '证书模板';
    const term = account.trim().toLowerCase();
    const matching = templates.filter(
        (t) =>
            (!year || t.year === year) &&
            (!level || t.rank === level) &&
            [t.file.title, t.file.filename].some((x) => x.toLowerCase().includes(term)),
    );
    const records = (certs.rows ?? []).filter(
        (c) =>
            (!year || year === issueYear(c)) &&
            (!level || level === c.level) &&
            [c.name, c.account_id, accounts.get(c.account_id), c.certificate_id].some((x) =>
                x?.toLowerCase().includes(term),
            ),
    );
    const total = isTemplate ? matching.length : records.length;
    const state = isTemplate ? files : certs;
    const years = choices(isTemplate ? templates.map((t) => t.year) : (certs.rows?.map(issueYear) ?? [])).reverse();
    const [preview, show] = useState<LibraryFile>();
    const reset = () => {
        jump(0);
        choose([]);
    };
    const action = useAction();

    async function download(items = ids) {
        if (!canExport) throw new Error('当前环境未开放证书导出');
        const blob = await fetchCertificateArchive(items);
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');

        anchor.href = url;
        anchor.download = '已签发证书.zip';
        try {
            anchor.click();
        } finally {
            window.setTimeout(() => URL.revokeObjectURL(url), 15000);
        }

        return '证书 ZIP 已下载';
    }

    return (
        <section className="zg-cert-shelf roster-panel">
            <div className="roster-toolbar">
                <Input
                    prefix={<SearchOutlined />}
                    aria-label="搜索证书"
                    placeholder={isTemplate ? '搜索证书名称、文件名' : '搜索姓名、账号、证书编号'}
                    allowClear
                    style={{ maxWidth: 255 }}
                    value={account}
                    onChange={(e) => {
                        setAccount(e.target.value);
                        reset();
                    }}
                />
                <div className="roster-summary">
                    筛选结果 <strong>{state.rows ? total : '—'}</strong> 份
                    <Button
                        disabled={!account && !year && !level}
                        onClick={() => {
                            setAccount('');
                            setLevel('');
                            setYear('');
                            reset();
                        }}
                    >
                        清空筛选
                    </Button>
                </div>
                <Segmented
                    options={['证书模板', '颁发记录']}
                    value={view}
                    onChange={(v) => {
                        switchView(String(v));
                        setAccount('');
                        setLevel('');
                        setYear('');
                        reset();
                    }}
                />
            </div>
            <FilterChips
                items={[
                    [
                        '搜索',
                        account,
                        () => {
                            setAccount('');
                            reset();
                        },
                    ],
                    [
                        '认定等级',
                        level,
                        () => {
                            setLevel('');
                            reset();
                        },
                    ],
                    [
                        '年度',
                        year,
                        () => {
                            setYear('');
                            reset();
                        },
                    ],
                ]}
            />
            <div className="zg-cert-scroll">
                <table className="roster-table">
                    <thead>
                        <tr>
                            {(isTemplate
                                ? ['预览', '证书名称', '认定等级', '适用年度', '版本', '状态', '操作']
                                : ['选择', '姓名／账号', '学校', '认定等级', '证书编号', '通过时间', '操作']
                            ).map((h) => (
                                <th key={h}>
                                    {h === '认定等级' ? (
                                        <ColumnFilter label={h} active={!!level}>
                                            <Select
                                                style={{ width: 200 }}
                                                placeholder="全部等级"
                                                aria-label="证书等级"
                                                allowClear
                                                showSearch={{ optionFilterProp: 'label' }}
                                                value={level || undefined}
                                                options={LEVELS.map((value) => ({ value, label: value }))}
                                                onChange={(v) => {
                                                    setLevel(v || '');
                                                    reset();
                                                }}
                                            />
                                        </ColumnFilter>
                                    ) : h === '适用年度' || h === '通过时间' ? (
                                        <ColumnFilter label={h} active={!!year}>
                                            <Select
                                                style={{ width: 200 }}
                                                placeholder="全部年度"
                                                aria-label="年度"
                                                allowClear
                                                showSearch={{ optionFilterProp: 'label' }}
                                                value={year || undefined}
                                                options={years}
                                                onChange={(v) => {
                                                    setYear(v || '');
                                                    reset();
                                                }}
                                            />
                                        </ColumnFilter>
                                    ) : (
                                        h
                                    )}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {isTemplate
                            ? matching.slice(offset, offset + 20).map((t) => (
                                  <tr key={t.file.file_id}>
                                      <td>
                                          <button
                                              className="zg-pdf"
                                              onClick={() => show(t.file)}
                                              aria-label={'预览' + t.file.title}
                                          >
                                              PDF
                                          </button>
                                      </td>
                                      <td>{t.file.title}</td>
                                      <td>{t.rank || '未标注'}</td>
                                      <td>{t.year || '未标注'}</td>
                                      <td>{t.edition ? 'V' + t.edition : '—'}</td>
                                      <td>
                                          <Tag>已入库</Tag>
                                      </td>
                                      <td>
                                          <Button type="link" onClick={() => show(t.file)}>
                                              预览
                                          </Button>
                                          <Button
                                              type="link"
                                              onClick={() =>
                                                  void action.run(async () => {
                                                      await downloadLibraryFile(t.file);
                                                      return '模板已下载';
                                                  })
                                              }
                                          >
                                              下载
                                          </Button>
                                      </td>
                                  </tr>
                              ))
                            : records.slice(offset, offset + 20).map((c) => (
                                  <tr key={c.certificate_id}>
                                      <td>
                                          <input
                                              aria-label={'选择证书' + c.certificate_id}
                                              type="checkbox"
                                              checked={ids.includes(c.certificate_id)}
                                              disabled={!ids.includes(c.certificate_id) && ids.length >= 20}
                                              onChange={(e) =>
                                                  choose(
                                                      e.target.checked
                                                          ? [...ids, c.certificate_id]
                                                          : ids.filter((id) => id !== c.certificate_id),
                                                  )
                                              }
                                          />
                                      </td>
                                      <td>
                                          {c.name}
                                          <small style={{ display: 'block' }}>
                                              {accounts.get(c.account_id) || c.account_id}
                                          </small>
                                      </td>
                                      <td>{c.school || '—'}</td>
                                      <td>{c.level}</td>
                                      <td>{c.certificate_id}</td>
                                      <td>
                                          {c.approved_at_ms
                                              ? new Date(c.approved_at_ms).toLocaleDateString('zh-CN')
                                              : '—'}
                                      </td>
                                      <td>
                                          <Button
                                              type="link"
                                              disabled={!canExport || action.busy}
                                              onClick={() => void action.run(() => download([c.certificate_id]))}
                                          >
                                              下载
                                          </Button>
                                      </td>
                                  </tr>
                              ))}
                    </tbody>
                </table>
            </div>
            {state.error ? (
                <p role="alert">{state.error}</p>
            ) : !state.rows ? (
                <p>读取中…</p>
            ) : !total ? (
                <Empty
                    description={
                        term || level || year
                            ? '暂无匹配记录'
                            : isTemplate
                              ? '暂无证书模板，可从右上角上传 PDF'
                              : '暂无已颁发证书'
                    }
                />
            ) : null}
            <footer>
                共 {state.rows ? total : '—'} 份 · 每页 20 份
                <Pagination
                    label="证书分页"
                    page={offset / 20 + 1}
                    totalPages={Math.max(1, Math.ceil(total / 20))}
                    onChange={(p) => jump((p - 1) * 20)}
                />
            </footer>
            {!isTemplate && (
                <footer>
                    每批最多 20 件，每件 PDF 最多 5 MiB，合计最多 25 MiB。
                    <Button
                        disabled={!ids.length || !canExport}
                        loading={action.busy}
                        onClick={() => void action.run(() => download())}
                    >
                        下载选中证书（{ids.length}）
                    </Button>
                </footer>
            )}
            {action.message && <p role="status">{action.message}</p>}
            {preview && <Preview file={preview} close={() => show(undefined)} />}
        </section>
    );
}
function issueYear(c: Certificate) {
    return c.approved_at_ms ? String(new Date(c.approved_at_ms).getFullYear()) : '';
}
function Preview({ file, close }: { file: LibraryFile; close: () => void }) {
    const [url, setUrl] = useState(''),
        [error, setError] = useState('');
    useEffect(() => {
        const ctl = new AbortController();
        let path = '';
        async function open() {
            const blob = await readFileContent(
                () =>
                    request(
                        'library/files/' +
                            encodeURIComponent(file.file_id) +
                            '/content?disposition=download&content_version=' +
                            file.content_version,
                        undefined,
                        'GET',
                        ctl.signal,
                    ),
                file,
            );
            if ((await blob.slice(0, 5).text()) !== '%PDF-') throw Error('文件不是有效的 PDF');
            ctl.signal.throwIfAborted();
            path = URL.createObjectURL(blob.slice(0, blob.size, 'application/pdf'));
            setUrl(path);
        }
        void open().catch((e) => {
            if (!ctl.signal.aborted) setError(e.message);
        });
        return () => {
            ctl.abort();
            if (path) URL.revokeObjectURL(path);
        };
    }, [file]);
    return (
        <Modal open centered title={file.title} footer={null} width={950} onCancel={close}>
            {url ? (
                <iframe title="证书模板预览" src={url} style={{ width: '100%', height: '68vh', border: 0 }} />
            ) : (
                error || '正在读取 PDF…'
            )}
        </Modal>
    );
}
