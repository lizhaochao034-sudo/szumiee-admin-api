import { useAdminSession } from '../auth/session';
import { Button, Tabs } from 'antd';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { CERT, LEVELS, useRead } from './data';
import { Panel } from './panels';
import { Certificates } from './Certificates';
import { ManualAward } from './ManualAward';
import { CertificateTemplateUpload } from './CertificateTemplateUpload';
import './cert.css';
import './certification-page.css';
import { statuses, type CertificateScope } from './applications/model';
import { Applications } from './applications/ApplicationList';

// @returns 从等级下钻进入的认定工作台。
export function CertificationPage() {
    const permissions = useAdminSession().identity.write_capabilities;
    const canAward = permissions?.['manual_award_write'] === true;
    const canUpload = permissions?.['library_file_write'] === true;
    const [params] = useSearchParams();
    const level = params.get('level') || '';
    const requestedStatus = params.get('status') ?? '';
    const status = Object.hasOwn(statuses, requestedStatus) ? requestedStatus : '';
    const isDetail = !!params.get('application');
    const [template, showTemplate] = useState(false);
    const [notice, setNotice] = useState('');
    const [manual, showManual] = useState(false);
    const [revision, refresh] = useState(0);
    const overview = useRead<{ certifications?: Record<string, number> | null }>('overview', revision);
    const [pendingAttempt, retryPending] = useState(0);
    const pending = useRead<{ pending_total?: number }>(
        isDetail ? null : CERT + 'applications?limit=1',
        revision + pendingAttempt,
    );
    const pendingCount = pending.data?.['pending_total'];
    const [tab, setTab] = useState('applications');
    const [certificateScope, setCertificateScope] = useState<CertificateScope>();
    const [certificateView, refreshCertificateView] = useState(0);

    // 复用模板操作的反馈位置，在显示授级表单前检查当前会话。
    function openManual() {
        if (!canAward) return setNotice('当前会话未开放人工授级');
        setNotice('');
        showManual(true);
    }

    function openCertificates(scope?: CertificateScope) {
        setCertificateScope(scope);
        refreshCertificateView((view) => view + 1);
        setTab('certificates');
    }

    return (
        <Panel
            title={isDetail ? '认定申请详情' : '工程师认定'}
            caption={isDetail ? 'CERTIFICATION REVIEW' : 'ENGINEER CERTIFICATION'}
            actions={
                !isDetail && (
                    <>
                        <Button aria-disabled={!canAward || undefined} onClick={openManual}>
                            非审核授级
                        </Button>
                        <Button
                            aria-disabled={!canUpload || undefined}
                            onClick={() => {
                                if (!canUpload) return setNotice('当前会话未开放资料上传');
                                setNotice('');
                                showTemplate(true);
                            }}
                        >
                            上传证书模板
                        </Button>
                        {notice && <span role="status">{notice}</span>}
                    </>
                )
            }
        >
            {!isDetail && (
                <>
                    <section aria-label="四级获证人数" className="cert-counts">
                        {LEVELS.map((rank) => {
                            const count = overview.data?.certifications?.[rank];
                            return (
                                <article key={rank} aria-label={rank + '获证人数'}>
                                    <span>
                                        通过{rank}
                                        工程师认定
                                    </span>
                                    <strong>
                                        {typeof count === 'number'
                                            ? count + ' 人'
                                            : overview.data || overview.error
                                              ? '数据暂不可用'
                                              : '读取中…'}
                                    </strong>
                                </article>
                            );
                        })}
                        <article aria-label="待确认申请数">
                            <span>待确认</span>
                            <strong aria-live="polite">
                                {typeof pendingCount === 'number'
                                    ? pendingCount + ' 条'
                                    : pending.error
                                      ? '读取失败'
                                      : pending.data
                                        ? '暂未提供'
                                        : '读取中…'}
                            </strong>

                            {pending.error && (
                                <Button size="small" onClick={() => retryPending((attempt) => attempt + 1)}>
                                    重试待确认统计
                                </Button>
                            )}
                        </article>
                    </section>
                    {(overview.error || overview.data?.['certifications'] === null) && (
                        <Button onClick={() => refresh((n) => n + 1)}>重试获证统计</Button>
                    )}
                    <ManualAward
                        open={manual && canAward}
                        close={() => showManual(false)}
                        onGranted={() => {
                            refresh((n) => n + 1);
                            refreshCertificateView((n) => n + 1);
                        }}
                    />
                    {canUpload && template && (
                        <CertificateTemplateUpload
                            close={() => showTemplate(false)}
                            onSaved={() => {
                                showTemplate(false);
                                openCertificates();
                                setNotice('模板已保存到资料库');
                            }}
                        />
                    )}
                </>
            )}
            <Tabs
                className={isDetail ? 'cert-detail-tabs' : 'cert-view-tabs'}
                tabBarExtraContent={
                    !isDetail && tab === 'applications'
                        ? { left: <h2 id="cert-application-heading">工程师认定申请</h2> }
                        : undefined
                }
                tabPlacement="top"
                activeKey={isDetail ? 'applications' : tab}
                onChange={setTab}
                items={[
                    {
                        key: 'applications',
                        label: '认定申请',
                        children: (
                            <Applications
                                key={level + ':' + status}
                                status={status}
                                openCertificates={openCertificates}
                                refreshTotals={() => refresh((n) => n + 1)}
                                level={LEVELS.includes(level) ? level : ''}
                            />
                        ),
                    },
                    {
                        key: 'certificates',
                        label: '证书管理',
                        children: (
                            <Certificates
                                key={certificateView}
                                initialAccount={certificateScope?.['account']}
                                initialLevel={certificateScope?.['level']}
                            />
                        ),
                    },
                    {
                        key: 'manual',
                        label: '人工授级',
                        children: (
                            <>
                                <Button aria-disabled={!canAward || undefined} onClick={openManual}>
                                    打开授级表单
                                </Button>
                                <p>暂不支持查询授级历史。</p>
                            </>
                        ),
                    },
                ]}
            />
        </Panel>
    );
}
