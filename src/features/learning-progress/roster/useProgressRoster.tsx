// 协调学习名单查询参数、筛选、分页及统计读取。
import { exampleRouteId } from '../../learning-data/sharedLearningSnapshot';
import { Avatar, Select, message } from 'antd';
import type { TableColumnsType } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { activeLearners, courseStatistics, listProgressRoster, rosterRoutes, routeRoster } from '../progressRosterData';
import type { CourseStat } from '../progressRosterData';
import type { StudentRosterRow } from '../model';
import { listSharedProgressRoster } from '../progressApi';
import { isLearningPrototypePreview } from '../previewMode';
import { useReleasedStats } from '../useReleasedStats';
import styles from '../ProgressRoster.module.css';
import { ROSTER_PAGE_SIZE, ROSTER_PAGE_PARAM, rosterColumnWidths, type RosterLoad } from './model';
import { fieldKeys, identityNames, fieldValue, optionLabel } from './filters';
import { FilterHeader } from './FilterHeader';
import { ratioText } from './statisticsModel';
import { Track } from './CourseStatistics';

// 协调学习名单查询参数、筛选、分页及统计读取。
export function useProgressRoster(learningProgressPath: string) {
    const [params, setParams] = useSearchParams();
    const [demo] = useState(isLearningPrototypePreview);
    const [load, setLoad] = useState<RosterLoad>();
    const [attempt, setAttempt] = useState(0);
    const [statsAttempt, setStatsAttempt] = useState(0);
    const [open, setOpen] = useState(false);
    const [audit, setAudit] = useState<CourseStat>();
    const [exportOpen, setExportOpen] = useState(false);
    const [messageApi, messageHolder] = message.useMessage();
    useEffect(() => {
        const controller = new AbortController();
        const request: Promise<RosterLoad> = demo
            ? listProgressRoster(controller.signal).then((data) => ({ mode: 'demo', data }))
            : listSharedProgressRoster(controller.signal).then((rows) => ({ mode: 'shared', rows }));
        void request.then(
            (result) => {
                if (!controller.signal.aborted) setLoad(result);
            },
            (error: unknown) => {
                if (!controller.signal.aborted)
                    setLoad({ mode: 'error', forbidden: error instanceof Response && error.status === 403 });
            },
        );
        return () => controller.abort();
    }, [attempt, demo]);

    const setParam = (key: string, value: string | string[]) =>
        setParams(
            (current) => {
                const next = new URLSearchParams(current);
                next.delete(key);
                if (key !== 'statsSchool' && key !== ROSTER_PAGE_PARAM) next.delete(ROSTER_PAGE_PARAM);
                for (const item of typeof value === 'string' ? [value] : value) if (item) next.append(key, item);
                return next;
            },
            { replace: true },
        );
    const demoRows = load?.mode === 'demo' ? load.data.rows : [];
    const sharedRows = load?.mode === 'shared' ? load.rows : [];
    const sharedRoutes = [
        ...new Map(
            sharedRows.flatMap(({ routeId, route, routePublished }) =>
                routeId && routeId !== exampleRouteId && route
                    ? [[routeId, { id: routeId, name: route, published: routePublished }] as const]
                    : [],
            ),
        ).values(),
    ];
    const routes = demo ? rosterRoutes : sharedRoutes;
    const route = routes.find(({ id }) => id === params.get('route'));
    const demoRoute = demo ? rosterRoutes.find(({ id }) => id === route?.id) : undefined;
    const school = params.get('statsSchool') ?? '';
    const released = useReleasedStats(route?.id ?? '', school, load?.mode === 'shared', attempt + statsAttempt);
    const query = params.get('q') ?? '';
    const filters = fieldKeys.map((field) => ({ field, values: params.getAll(field) }));
    const canClear = Boolean(query || filters.some(({ values }) => values.length));
    const clear = () =>
        setParams(
            (current) => {
                const next = new URLSearchParams(current);
                for (const key of ['q', ...fieldKeys, ROSTER_PAGE_PARAM]) next.delete(key);
                return next;
            },
            { replace: true },
        );

    const roster = demo
        ? routeRoster(demoRows, demoRoute?.id ?? '')
        : sharedRows.filter((row) => !route || row.routeId === route.id);
    const visible = roster.filter(
        (row) =>
            (row.name + ' ' + row.account).toLowerCase().includes(query.trim().toLowerCase()) &&
            filters.every(({ field, values }) => {
                if (!values.length) return true;
                if (field === 'identity') return values.some((value) => (row.identities ?? []).includes(value));
                if (field === 'department')
                    return values.some(
                        (value) => value === row.department || (row.campDepartments ?? []).includes(value),
                    );
                return values.includes(fieldValue(row, field));
            }),
    );
    const totalPages = Math.max(1, Math.ceil(visible.length / ROSTER_PAGE_SIZE));
    const requestedPage = Number(params.get(ROSTER_PAGE_PARAM));
    const rosterPage = Number.isSafeInteger(requestedPage) ? Math.min(Math.max(requestedPage, 1), totalPages) : 1;
    const pageStart = (rosterPage - 1) * ROSTER_PAGE_SIZE;
    const pageRows = visible.slice(pageStart, pageStart + ROSTER_PAGE_SIZE);

    const stats = demo ? courseStatistics(demoRows, demoRoute?.id ?? '', school) : [];
    const allLearners = demo ? activeLearners(demoRows, demoRoute?.id ?? '') : [];
    // DEC-083 规定概况和集体导出共用已分配到发布路线的在训名单，课程卡单独按任务进度统计。
    const sharedLearningRows = demo
        ? []
        : roster.filter((row) => row.training === 'active' && row.routePublished === true);
    const associationCount = allLearners.filter(
        ({ organisation, school }) => organisation === 'association' && school === '深圳大学',
    ).length;
    const sharedAssociationCount = sharedLearningRows.filter(
        (row) => row.school === '深圳大学' && !row.campDepartments?.length,
    ).length;
    const campCount = demo
        ? allLearners.filter(({ organisation }) => organisation === 'camp').length
        : sharedLearningRows.filter((row) => row.campDepartments?.length).length;
    const initial = stats.filter(({ stage }) => stage === '初阶');
    const preview = initial.slice(0, 4);
    const columns: TableColumnsType<StudentRosterRow> = [
        {
            key: 'name',
            title: '姓名／账号',
            width: 190,
            render: (_, row) => (
                <div className={`${styles.identity} roster-identity`}>
                    <Avatar size={28} src={row.avatarUrl}>
                        {row.name.slice(-2)}
                    </Avatar>
                    <span>
                        <strong>{row.name}</strong>
                        <small>{row.account || '暂无账号'}</small>
                    </span>
                </div>
            ),
        },
        ...filters.map(({ field, values }) => {
            const defaults = field === 'progress' ? ['0', '1', '100'] : field === 'tutor' ? ['待分配'] : [];
            const fieldOptions =
                field === 'identity'
                    ? roster.flatMap((row) => row.identities ?? [])
                    : field === 'department'
                      ? roster.flatMap((row) => [fieldValue(row, field), ...(row.campDepartments ?? [])])
                      : roster.map((row) => fieldValue(row, field));
            const options = [...new Set([...fieldOptions, ...defaults, ...values])].sort((a, b) =>
                optionLabel(field, a).localeCompare(optionLabel(field, b), 'zh-CN'),
            );
            return {
                key: field,
                width: rosterColumnWidths[field],
                title: (
                    <FilterHeader
                        field={field}
                        options={options}
                        selected={values}
                        onApply={(next) => setParam(field, next)}
                    />
                ),
                render: (_: unknown, row: StudentRosterRow) =>
                    field === 'progress' ? (
                        <div className={`${styles.rowProgress} roster-progress`}>
                            <Track value={row.percent} label={row.name + '学习进度'} />
                            <small>{ratioText(row.percent)}</small>
                        </div>
                    ) : field === 'stage' ? (
                        <span className={styles.stageTag} data-empty={!row.stage} data-level={row.stage}>
                            {fieldValue(row, field)}
                        </span>
                    ) : field === 'identity' ? (
                        <span className={`${styles.identityTags} roster-tags`}>
                            {(row.identities ?? []).length ? (
                                row.identities?.map((identity) => (
                                    <span className={`${styles.identityTag} roster-identity-tag`} key={identity}>
                                        {identityNames[identity] ?? identity}
                                    </span>
                                ))
                            ) : (
                                <span className={styles.mutedValue}>未记录身份</span>
                            )}
                        </span>
                    ) : field === 'course' ? (
                        <span className={row.currentCourse ? styles.courseName : styles.mutedValue}>
                            {fieldValue(row, field)}
                        </span>
                    ) : field === 'department' ? (
                        <span className={row.department ? styles.departmentValue : styles.mutedValue}>
                            {fieldValue(row, field)}
                        </span>
                    ) : (
                        fieldValue(row, field)
                    ),
            };
        }),
        {
            key: 'actions',
            title: '操作',
            width: 115,
            render: (_, row) => (
                <Link
                    to={{
                        pathname: learningProgressPath + '/students/' + encodeURIComponent(row.id),
                        search: params.toString(),
                    }}
                >
                    查看详情<span className={styles.srOnly}> {row.name}</span>
                </Link>
            ),
        },
    ];
    const routeSelect = (
        <div className={styles.route}>
            <span>学习路线</span>
            <Select
                aria-label="学习路线"
                size="small"
                value={route?.id ?? ''}
                onChange={(value) => setParam('route', value)}
                options={[
                    { value: '', label: '全部路线' },
                    ...routes.map(({ id, name, published }) => ({
                        value: id,
                        label: name + (published === false ? '（未发布）' : ''),
                    })),
                ]}
            />
        </div>
    );
    return {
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
    };
}
