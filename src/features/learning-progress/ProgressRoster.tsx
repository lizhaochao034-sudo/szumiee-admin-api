import { DownloadOutlined, DownOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Modal, Select, Table } from 'antd';
import { Link } from 'react-router';
import { learningProgressPath } from '../../app/navigation';
import LearningPageHeader from '../../shared/LearningPageHeader';
import { Pagination } from '../../shared/Pagination';
import { certificationLevels, rosterRoutes, rosterSchools } from './progressRosterData';
import { CourseSummary, ExportScope } from './ProgressReport';
import styles from './ProgressRoster.module.css';
import { ROSTER_PAGE_PARAM } from './roster/model';
import { fields, optionLabel } from './roster/filters';
import { countLabels, stages, ratioText } from './roster/statisticsModel';
import { CourseTile, AuditContents } from './roster/CourseStatistics';
import { useProgressRoster } from './roster/useProgressRoster';

/** 展示真实学习名单，原型预览使用单独的演示名单和统计。 */
export default function ProgressRoster() {
    const {
        params,
        demo,
        load,
        setLoad,
        setAttempt,
        setStatsAttempt,
        open,
        setOpen,
        audit,
        setAudit,
        exportOpen,
        setExportOpen,
        messageApi,
        messageHolder,
        setParam,
        sharedRows,
        route,
        school,
        released,
        query,
        filters,
        canClear,
        clear,
        roster,
        visible,
        totalPages,
        rosterPage,
        pageRows,
        stats,
        allLearners,
        sharedLearningRows,
        associationCount,
        sharedAssociationCount,
        campCount,
        initial,
        preview,
        columns,
        routeSelect,
    } = useProgressRoster(learningProgressPath);
    return (
        <section className={styles.page}>
            {messageHolder}
            <LearningPageHeader
                title="学习情况"
                eyebrow="LEARNING INSIGHTS"
                actions={
                    <Button
                        type="primary"
                        data-learning-primary=""
                        icon={<DownloadOutlined />}
                        disabled={!load || load.mode === 'error'}
                        onClick={() => setExportOpen(true)}
                    >
                        集体导出
                    </Button>
                }
            />
            {demo ? (
                <div className={styles.summary} data-expanded={open}>
                    <section className={styles.overview} aria-label="成员概况">
                        <h2>成员概况</h2>
                        <div className={styles.total}>
                            <span>一共在学</span>
                            <strong>
                                {allLearners.length}
                                <small>人</small>
                            </strong>
                        </div>
                        <div className={styles.subtotal}>
                            <span>深大协会在学</span>
                            <b>
                                {associationCount}
                                <small>人</small>
                            </b>
                        </div>
                        <div className={styles.subtotal}>
                            <span>卓工训练营在学</span>
                            <b>
                                {campCount}
                                <small>人</small>
                            </b>
                        </div>
                    </section>
                    <section className={styles.courseCard} aria-label="课程完成情况">
                        {routeSelect}
                        <div className={styles.courseHeader}>
                            <div>
                                <h2>
                                    课程完成情况 <span>{stats.length}门课程</span>
                                </h2>
                                <p>
                                    {preview.length
                                        ? '初阶课程概览 · 展示 ' +
                                          preview.length +
                                          ' / ' +
                                          initial.length +
                                          ' 门，展开查看完整路线'
                                        : '展开查看完整路线与课程详情'}
                                </p>
                            </div>
                            <div className={styles.headerControls}>
                                {routeSelect}
                                <div className={styles.statsSchool}>
                                    <span>统计院校</span>
                                    <Select
                                        aria-label="统计院校"
                                        size="small"
                                        value={school}
                                        onChange={(value) => setParam('statsSchool', value)}
                                        options={[
                                            { value: '', label: '全部院校' },
                                            ...rosterSchools.map((value) => ({ value, label: value })),
                                        ]}
                                    />
                                </div>
                                <button
                                    className={styles.fold}
                                    type="button"
                                    aria-expanded={open}
                                    aria-controls="roster-course-panel"
                                    onClick={() => setOpen(!open)}
                                >
                                    {open ? '收起详情' : '展开详情'} <DownOutlined />
                                </button>
                            </div>
                        </div>
                        {!open && (
                            <div className={styles.preview} aria-label="初阶课程概览">
                                {preview.length ? (
                                    preview.map((stat) => <CourseTile key={stat.id} stat={stat} />)
                                ) : (
                                    <div className={styles.previewEmpty}>
                                        {stats.length
                                            ? '当前路线暂无初阶课程，展开查看其他阶段。'
                                            : '暂无已发布课程，发布路线后即可查看概览。'}
                                    </div>
                                )}
                            </div>
                        )}
                        <div className={styles.courseContent} id="roster-course-panel" hidden={!open}>
                            {stats.length ? (
                                stages.map((stage) => {
                                    const courses = stats.filter((stat) => stat.stage === stage);
                                    return (
                                        courses.length > 0 && (
                                            <section className={styles.courseStage} data-stage={stage} key={stage}>
                                                <div className={styles.stageHeading}>
                                                    <h3>{stage}课程</h3>
                                                    <span>{courses.length}门课程</span>
                                                </div>
                                                <div className={styles.courseGrid}>
                                                    {courses.map((stat) => (
                                                        <CourseTile
                                                            stat={stat}
                                                            key={stat.id}
                                                            onAudit={() => setAudit(stat)}
                                                        />
                                                    ))}
                                                </div>
                                            </section>
                                        )
                                    );
                                })
                            ) : (
                                <p className={styles.courseEmpty}>
                                    {route ? '该路线暂无已发布课程。' : '暂无已发布路线，请先在学习路线中发布。'}
                                </p>
                            )}
                        </div>
                    </section>
                </div>
            ) : (
                <div className={styles.summary} data-source="shared" data-expanded={open}>
                    <section className={styles.overview} aria-label="成员概况">
                        <h2>成员概况</h2>
                        <div className={styles.total}>
                            <span>一共在学</span>
                            <strong>
                                {sharedLearningRows.length}
                                <small>人</small>
                            </strong>
                        </div>
                        <div className={styles.subtotal}>
                            <span>深大协会在学</span>
                            <b>
                                {sharedAssociationCount}
                                <small>人</small>
                            </b>
                        </div>
                        <div className={styles.subtotal}>
                            <span>卓工训练营在学</span>
                            <b>
                                {campCount}
                                <small>人</small>
                            </b>
                        </div>
                        {released?.error && <p role="status">{released.error}</p>}
                        {released?.error && (
                            <Button size="small" onClick={() => setStatsAttempt((value) => value + 1)}>
                                重试发布课程统计
                            </Button>
                        )}
                    </section>
                    <section className={styles.courseCard} aria-label="课程完成情况">
                        <CourseSummary
                            school={school}
                            schools={[...new Set(sharedRows.flatMap((row) => (row.school ? [row.school] : [])))]}
                            routeControl={routeSelect}
                            released={released}
                            isExpanded={open}
                            onToggle={() => setOpen(!open)}
                            onRetryReleased={() => setStatsAttempt((value) => value + 1)}
                            onSchool={(value) => setParam('statsSchool', value)}
                        />
                    </section>
                </div>
            )}
            {load?.mode === 'error' ? (
                <Alert
                    type="error"
                    title={load.forbidden ? '无权查看学习名单' : '名单加载失败'}
                    action={
                        !load.forbidden && (
                            <Button
                                onClick={() => {
                                    setLoad(undefined);
                                    setAttempt((value) => value + 1);
                                }}
                            >
                                重试
                            </Button>
                        )
                    }
                />
            ) : (
                <section className={`${styles.list} roster-panel`} aria-label="学习名单">
                    <div className={`${styles.toolbar} roster-toolbar`}>
                        <Input
                            className={styles.search}
                            prefix={<SearchOutlined />}
                            placeholder="搜索姓名、账号"
                            allowClear
                            aria-label="搜索成员"
                            value={query}
                            onChange={(event) => setParam('q', event.target.value)}
                        />
                        <div className={styles.toolbarRight}>
                            <span role="status">
                                筛选结果 <strong>{visible.length}</strong> 人
                            </span>
                            <Button size="small" disabled={!canClear} onClick={clear}>
                                清空筛选
                            </Button>
                        </div>
                    </div>
                    {canClear && (
                        <div className={`${styles.chips} roster-chips`} role="group" aria-label="当前筛选条件">
                            {query && (
                                <button type="button" aria-label="移除搜索筛选" onClick={() => setParam('q', '')}>
                                    <span>搜索：{query}</span> ×
                                </button>
                            )}
                            {filters.flatMap(({ field, values }) =>
                                values.map((value) => (
                                    <button
                                        key={field + '|' + value}
                                        type="button"
                                        aria-label={'移除' + fields[field] + optionLabel(field, value) + '筛选'}
                                        onClick={() =>
                                            setParam(
                                                field,
                                                values.filter((item) => item !== value),
                                            )
                                        }
                                    >
                                        {fields[field]}：{optionLabel(field, value)} <span aria-hidden="true">×</span>
                                    </button>
                                )),
                            )}
                        </div>
                    )}
                    <Table
                        className={`${styles.table} roster-table`}
                        tableLayout="fixed"
                        columns={columns}
                        dataSource={pageRows}
                        rowKey="id"
                        loading={!load}
                        pagination={false}
                        scroll={{ x: 1350 }}
                        locale={{
                            emptyText: (
                                <div className={styles.listEmpty}>
                                    <h3>{load ? '没有符合条件的成员' : '正在加载名单'}</h3>
                                    {load && (
                                        <Button size="small" onClick={clear} disabled={!canClear}>
                                            清空筛选
                                        </Button>
                                    )}
                                </div>
                            ),
                        }}
                    />
                    {load && (
                        <Pagination
                            page={rosterPage}
                            totalPages={totalPages}
                            onChange={(nextPage) => setParam(ROSTER_PAGE_PARAM, nextPage === 1 ? '' : String(nextPage))}
                            label="学习名单分页"
                        />
                    )}
                    <footer className={styles.footer}>
                        <span>
                            {roster.length} 位成员{demo && ' · 含历史记录'}
                        </span>
                        {demo && <span>个人导出在学习详情页中</span>}
                    </footer>
                </section>
            )}
            {load?.mode === 'demo' && load.data.demos.length > 0 && (
                <nav className={styles.demoLinks} aria-label="演示学员详情">
                    <span>演示学员详情</span>
                    {load.data.demos.map(({ name, id }) => (
                        <Link
                            key={id}
                            to={{
                                pathname: learningProgressPath + '/students/' + encodeURIComponent(id),
                                search: params.toString(),
                            }}
                        >
                            {name}
                        </Link>
                    ))}
                </nav>
            )}
            {!demo && exportOpen && load?.mode === 'shared' && (
                <ExportScope
                    rows={visible}
                    total={roster.length}
                    released={released}
                    routeName={route?.name ?? '全部路线'}
                    school={school}
                    rosterLearning={sharedLearningRows.length}
                    onClose={() => setExportOpen(false)}
                />
            )}
            {demo && (
                <>
                    <Modal
                        open={Boolean(audit)}
                        title="核对课程统计"
                        width={720}
                        onCancel={() => setAudit(undefined)}
                        footer={<Button onClick={() => setAudit(undefined)}>关闭</Button>}
                    >
                        {audit && <AuditContents stat={audit} />}
                    </Modal>
                    <Modal
                        open={exportOpen}
                        title="集体学习情况导出"
                        width={780}
                        onCancel={() => setExportOpen(false)}
                        footer={[
                            <Button key="close" onClick={() => setExportOpen(false)}>
                                关闭
                            </Button>,
                            <Button
                                key="preview"
                                icon={<DownloadOutlined />}
                                type="primary"
                                onClick={() => {
                                    setExportOpen(false);
                                    void messageApi.success('导出成功状态示意，未生成或下载业务文件');
                                }}
                            >
                                预览导出反馈
                            </Button>,
                        ]}
                    >
                        <div className={styles.exportReview}>
                            <Alert
                                showIcon
                                icon={<DownloadOutlined />}
                                title={
                                    '学习路线：' + (route?.name ?? '全部路线') + ' · ' + allLearners.length + ' 人在学'
                                }
                            />
                            <p>
                                路线名单 {roster.length} 人（含历史记录），列表筛选命中 {visible.length} 人。
                            </p>
                            <h3>课程完成统计 · {school || '全部院校'}</h3>
                            {stats.length ? (
                                <div className={styles.exportTable}>
                                    <table>
                                        <thead>
                                            <tr>
                                                {['路线', '阶段', '课程', ...countLabels, '完成比例'].map((label) => (
                                                    <th key={label}>{label}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {stats.map((stat) => (
                                                <tr key={stat.id}>
                                                    <td>{rosterRoutes.find(({ id }) => id === stat.routeId)?.name}</td>
                                                    <td>{stat.stage}</td>
                                                    <td>{stat.name}</td>
                                                    <td>{stat.due.length}</td>
                                                    <td>{stat.learning.length}</td>
                                                    <td>{stat.completed.length}</td>
                                                    <td>{ratioText(stat.ratio)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <p>当前路线范围暂无已发布课程。</p>
                            )}
                            <h3>路线名单工程师认定人数</h3>
                            <p>
                                {certificationLevels
                                    .map(
                                        (level) =>
                                            level +
                                            ' ' +
                                            roster.filter(({ engineerLevel }) => engineerLevel?.includes(level))
                                                .length +
                                            ' 人',
                                    )
                                    .join(' · ')}
                            </p>
                        </div>
                    </Modal>
                </>
            )}
        </section>
    );
}
