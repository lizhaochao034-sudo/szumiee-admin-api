/**
 * @fileoverview 展示共享课程目录，维护本地搜索、状态筛选、分页与路线引用弹窗。
 *
 * 课程摘要与路线引用由上层页面读取后经 CourseLibrary 传入；筛选和分页都在已加载的摘要上完成，
 * 不额外请求，因此路线引用加载失败只影响“路线引用”列。
 */

import { ColumnFilter, FilterChips } from '../../shared/RosterControls';
import { Pagination } from '../../shared/Pagination';
import { SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Empty, Input, Modal, Select, Table, Tag } from 'antd';
import type { TableColumnsType } from 'antd';
import { useRef, useState } from 'react';
import {
    copySharedCourse,
    setCourseAvailability,
    type CourseAvailability,
    type SharedCourse,
} from '../learning-data/sharedCourseRepository';
import CourseVersions from './CourseVersions';
import type { RouteRecord } from '../learning-data/types';
import { referencingRoutes } from './courseEditorModel';
import styles from './CourseLibrary.module.css';

/** 目录的属性：课程摘要、路线引用及其重试回调、课程选择回调与隐藏标识。 */
type Props = {
    courses: SharedCourse[];
    routes?: RouteRecord[];
    referencesError?: string;
    retryReferences: () => void;
    onSelectCourse: (id: string) => void;
    onCopied?: (id: string) => void;
    onAvailabilityChanged?: (saved?: CourseAvailability) => void;
    hidden: boolean;
};

/** 目录每页条数，只在本地对已加载的摘要切片。 */
const CATALOG_PAGE_SIZE = 10;

/**
 * 把共享课程状态映射为中文标签，未知状态原样展示。
 *
 * 后端状态可能是 active、available、disabled、draft 或后续新增值；未识别的状态不阻断筛选，
 * 直接以原文同时作为标签和筛选项。
 *
 * @param course 共享课程目录条目。
 * @returns 用于展示和筛选的状态文本。
 */
function sharedCourseStatus(course: SharedCourse) {
    const status = course.status.trim();
    switch (status) {
        case 'active':
        case 'available':
            return '可用';
        case 'disabled':
            return '已停用';
        case 'draft':
            return '草稿';
        default:
            return status || '未提供';
    }
}

/**
 * 管理目录的搜索、状态筛选、分页与路线引用弹窗。
 *
 * 隐藏时返回 null 但保留内部筛选状态；目录刷新使页码越界时把页码钳制到最后一页，
 * 避免停留在空页。
 *
 * @param props 课程、路线引用及其重试回调、课程选择回调和隐藏标识。
 */
export default function SharedCourseCatalog({
    courses,
    routes,
    referencesError,
    retryReferences,
    onSelectCourse,
    onCopied,
    onAvailabilityChanged,
    hidden,
}: Props) {
    const [query, setQuery] = useState('');
    const [status, setStatus] = useState<string>();
    const [page, setPage] = useState(1);
    const [refsId, setRefsId] = useState<string>();
    const copyInFlight = useRef(false);
    const [copyingId, setCopyingId] = useState<string>();
    const [copyError, setCopyError] = useState('');
    const [availabilityTarget, setAvailabilityTarget] = useState<SharedCourse>();
    const [availabilityError, setAvailabilityError] = useState('');
    const [availabilityPending, setAvailabilityPending] = useState(false);
    const availabilityInFlight = useRef(false);
    const availabilityLabel = availabilityTarget?.['status'] === 'disabled' ? '启用' : '停用';
    const catalog = useRef<HTMLElement>(null);
    // 筛选项取当前目录出现过的状态，避免出现必定为空的选项。
    const statuses = [...new Set(courses.map(sharedCourseStatus))];
    const term = query.trim().toLocaleLowerCase();
    const filtered = courses.filter(
        (course) =>
            (!term || course.name.toLocaleLowerCase().includes(term)) &&
            (!status || status === sharedCourseStatus(course)),
    );
    const pageCount = Math.max(1, Math.ceil(filtered.length / CATALOG_PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    // 目录刷新后钳制页码，后续增加课程时不会跳回之前的越界页。
    if (currentPage !== page) setPage(currentPage);
    const start = (currentPage - 1) * CATALOG_PAGE_SIZE;
    const pageCourses = filtered.slice(start, start + CATALOG_PAGE_SIZE);
    const refs = refsId && routes ? referencingRoutes(routes, refsId) : [];

    /**
     * 更新课程目录的当前分页。
     * @param next 用户选中的页码。
     */
    function changePage(next: number) {
        if (next === currentPage) return;
        setPage(next);
        requestAnimationFrame(() => catalog.current?.scrollIntoView({ block: 'start' }));
    }

    async function copyCourse(id: string) {
        if (!onCopied || copyInFlight.current) return;
        copyInFlight.current = true;
        setCopyingId(id);
        setCopyError('');
        try {
            onCopied((await copySharedCourse(id)).course_id);
        } catch (error) {
            setCopyError(error instanceof Error ? error.message : '复制课程失败，请刷新课程库核对。');
        } finally {
            copyInFlight.current = false;
            setCopyingId(undefined);
        }
    }

    async function confirmAvailability() {
        if (!availabilityTarget || !onAvailabilityChanged || availabilityInFlight.current) return;
        availabilityInFlight.current = true;
        setAvailabilityPending(true);
        setAvailabilityError('');

        try {
            const result = await setCourseAvailability(availabilityTarget, availabilityLabel === '停用');
            onAvailabilityChanged(result);
        } catch (error) {
            setAvailabilityError(error instanceof Error ? error.message : '课程状态未确认，请核对课程目录。');
            onAvailabilityChanged();
        } finally {
            availabilityInFlight.current = false;
            setAvailabilityPending(false);
            setAvailabilityTarget(undefined);
        }
    }

    if (hidden) return null;

    // 列渲染器根据课程摘要返回名称、节数、状态及操作单元格。路线引用独立加载，缺少数据时显示占位。
    const columns: TableColumnsType<SharedCourse> = [
        {
            title: '课程名称',
            render: (_, course) => (
                <button type="button" className={styles.nameButton} onClick={() => onSelectCourse(course.course_id)}>
                    {course.name || '未命名课程'}
                </button>
            ),
        },
        { title: '节数', width: '10%', align: 'center', render: (_, course) => course.chapter_count },
        {
            title: '内容版本',
            width: '13%',
            align: 'center',
            render: (_, course) =>
                course.latest_version_number === undefined
                    ? '未提供'
                    : course.latest_version_number === null
                      ? '尚无可用版本'
                      : 'v' + course.latest_version_number,
        },
        {
            title: (
                <ColumnFilter label="状态" active={!!status}>
                    <Select
                        style={{ width: 200 }}
                        aria-label="课程状态"
                        placeholder="全部状态"
                        allowClear
                        value={status}
                        onChange={(value) => {
                            setStatus(value);
                            setPage(1);
                        }}
                        options={statuses.map((value) => ({ value, label: value }))}
                    />
                </ColumnFilter>
            ),
            width: '13%',
            align: 'center',
            render: (_, course) => (
                <Tag className={`${styles.statusTag} roster-state`} data-state={course.status.trim()}>
                    {sharedCourseStatus(course)}
                </Tag>
            ),
        },
        {
            title: '路线引用',
            width: '13%',
            align: 'center',
            render: (_, course) =>
                routes ? (
                    <Button onClick={() => setRefsId(course.course_id)}>
                        {referencingRoutes(routes, course.course_id).length} 条路线
                    </Button>
                ) : (
                    <span>—</span>
                ),
        },
        {
            title: '操作',
            width: '26%',
            align: 'center',
            render: (_, course) => (
                <div className={styles.headerActions}>
                    <CourseVersions historyOnly courseId={course.course_id} onSaved={async () => {}} />
                    {onCopied && (
                        <Button
                            size="small"
                            autoInsertSpace={false}
                            disabled={Boolean(copyingId)}
                            loading={copyingId === course.course_id}
                            onClick={() => void copyCourse(course.course_id)}
                        >
                            复制
                        </Button>
                    )}
                    {onAvailabilityChanged && (
                        <Button
                            data-admin-remove={course['status'] !== 'disabled'}
                            size="small"
                            autoInsertSpace={false}
                            onClick={() => setAvailabilityTarget(course)}
                        >
                            {course['status'] === 'disabled' ? '启用' : '停用'}
                        </Button>
                    )}
                </div>
            ),
        },
    ];

    return (
        <>
            {availabilityError && (
                <Alert type="error" title={availabilityError} closable onClose={() => setAvailabilityError('')} />
            )}
            {copyError && <Alert type="error" title={copyError} closable onClose={() => setCopyError('')} />}

            {referencesError ? (
                <p role="status">
                    路线引用加载失败。 <Button onClick={retryReferences}>重试路线引用</Button>
                </p>
            ) : (
                !routes && <p role="status">正在加载路线引用…</p>
            )}
            <section className={`${styles.catalog} roster-panel roster-catalog`} aria-label="课程目录" ref={catalog}>
                <section className="roster-toolbar" aria-label="课程筛选">
                    <Input
                        allowClear
                        type="search"
                        value={query}
                        prefix={<SearchOutlined />}
                        aria-label="搜索课程名称"
                        placeholder="搜索课程名称"
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setPage(1);
                        }}
                    />
                    <div className="roster-summary">
                        筛选结果 <strong>{filtered.length}</strong> 门
                        <Button
                            disabled={!status && !query}
                            onClick={() => {
                                setQuery('');
                                setStatus(undefined);
                                setPage(1);
                            }}
                        >
                            清空筛选
                        </Button>
                    </div>
                </section>
                <FilterChips
                    items={[
                        [
                            '课程',
                            query,
                            () => {
                                setQuery('');
                                setPage(1);
                            },
                        ],
                        [
                            '状态',
                            status,
                            () => {
                                setStatus(undefined);
                                setPage(1);
                            },
                        ],
                    ]}
                />
                <div tabIndex={0} role="region" aria-label="课程列表" className={styles.tableRegion}>
                    <Table
                        className="roster-table"
                        rowKey="course_id"
                        size="middle"
                        tableLayout="fixed"
                        columns={columns}
                        dataSource={pageCourses}
                        pagination={false}
                        locale={{
                            emptyText: (
                                <Empty
                                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                                    description={courses.length ? '没有符合条件的课程' : '暂无课程'}
                                />
                            ),
                        }}
                    />
                </div>
                <div className={styles.catalogFooter}>
                    {filtered.length > 0 && (
                        <div className={styles.catalogPagination}>
                            <Pagination
                                label="课程列表分页"
                                page={currentPage}
                                totalPages={pageCount}
                                onChange={changePage}
                            />
                            <span className={styles.pageCount} aria-live="polite">
                                {currentPage}/{pageCount}页
                            </span>
                        </div>
                    )}
                </div>
            </section>
            <Modal
                width={420}
                title={availabilityLabel + '课程'}
                open={Boolean(availabilityTarget)}
                confirmLoading={availabilityPending}
                cancelText="取消"
                okText={'确认' + availabilityLabel}
                okButtonProps={{
                    className: availabilityLabel === '停用' ? 'admin-remove-solid' : undefined,
                    danger: availabilityLabel === '停用',
                }}
                cancelButtonProps={{ disabled: availabilityPending, autoInsertSpace: false }}
                closable={!availabilityPending}
                keyboard={!availabilityPending}
                mask={{ closable: !availabilityPending }}
                onCancel={() => setAvailabilityTarget(undefined)}
                onOk={() => void confirmAvailability()}
            >
                <p>
                    确认{availabilityLabel}「{availabilityTarget?.['name']}」？
                </p>
                <p>
                    {availabilityLabel === '停用'
                        ? '课程将从路线新增候选中移除，已有路线引用保留。'
                        : '有可用版本的课程将重新出现在路线新增候选中。'}
                </p>
            </Modal>
            <Modal
                width={640}
                title="路线引用"
                open={Boolean(refsId)}
                onCancel={() => setRefsId(undefined)}
                footer={null}
                destroyOnHidden
            >
                {refs.length ? (
                    <ul>
                        {refs.map((route) => (
                            <li key={route.route_id}>{route.draft?.name || route.published?.name || '未命名路线'}</li>
                        ))}
                    </ul>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无路线引用" />
                )}
            </Modal>
        </>
    );
}
