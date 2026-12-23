/**
 * @fileoverview 本地演示中编辑路线受众范围、检查已发布路线匹配情况的两个弹窗。
 *
 * 受众规则为 ../learning-data/types.ts 的 RouteAudience（学校、身份组、定向加入、排除），
 * 命中人数统一由 audience-preview.ts 的 useAudiencePreview 计算；选项来自
 * repo.loadAudienceOptions，两个弹窗都不写入本地数据，结果经回调交给 RouteManagement。
 */

import { Alert, Button, Checkbox, Input, Modal, Select, Spin } from 'antd';
import { useEffect, useState } from 'react';
import type { LearningRepository, RouteAudience, RouteAudienceOptions, RouteRecord } from '../learning-data/types';
import { studentNames, useAudiencePreview, type Result } from './audience-preview';

/** 未设置受众时使用的空规则，四项均为空数组。 */
const emptyAudience: RouteAudience = {
    school_ids: [],
    identity_group_ids: [],
    included_student_ids: [],
    excluded_student_ids: [],
};
/**
 * 两个弹窗共用的数据契约。
 *
 * options 与 optionsError 互斥：读取失败时只展示错误，不渲染候选名单与影响统计；
 * repo 只用于即时预览命中范围，不改动本地数据。
 */
type AudienceData = {
    repo: LearningRepository;
    options?: RouteAudienceOptions;
    optionsError?: string;
    close: () => void;
};

/**
 * 编辑本地路线的适用学员范围，并实时预览命中人数。
 *
 * 学校勾选、身份组以及指定/排除名单共同构成 RouteAudience；影响人数由
 * useAudiencePreview 计算，预览未完成或选项未读取时禁用确认，避免回传未经计算的范围。
 * 确认后一次性回传整份规则，是否写入草稿由 RouteManagement 的 applyAudience 决定。
 *
 * @param props 当前规则、样例选项、本地仓储、关闭与确认回调。
 */
export function AudiencePicker({
    current,
    repo,
    options,
    optionsError,
    close,
    confirm,
}: AudienceData & {
    current?: RouteAudience;
    confirm: (value: RouteAudience) => void;
}) {
    const [value, setValue] = useState(current ?? emptyAudience);
    const [schoolsOpen, setSchoolsOpen] = useState(true);
    const [schoolQuery, setSchoolQuery] = useState('');
    const [studentQuery, setStudentQuery] = useState('');
    const [school, setSchool] = useState('');
    const preview = useAudiencePreview(repo, value);
    /**
     * 按学校标识取展示名称。
     *
     * 目录中没有该标识（如学校已被移除）时回退为「未登记学校」，避免筛选与命中列表出现空列。
     *
     * @param id 学员登记的学校标识。
     * @returns 学校名称或未登记提示。
     */
    const schoolName = (id: string) => options?.schools.find((item) => item.id === id)?.name ?? '未登记学校';
    const visibleSchools =
        options?.schools.filter(({ name }) => name.toLowerCase().includes(schoolQuery.trim().toLowerCase())) ?? [];
    const visibleStudents =
        options?.students.filter(
            (student) =>
                (!school || student.school_id === school) &&
                [student.name, student.account, schoolName(student.school_id)]
                    .join(' ')
                    .toLowerCase()
                    .includes(studentQuery.trim().toLowerCase()),
        ) ?? [];

    /**
     * 批量写入某一项受众规则，并保持标识去重。
     *
     * 勾选时合并已有标识并按 Set 去重（「指定当前筛选学员」可能重复覆盖同一人），
     * 取消时只移除本次涉及的标识，规则中的其他项保持不变。
     *
     * @param field 要更新的规则字段。
     * @param ids 本次选择涉及的标识。
     * @param checked 选中时加入对应规则，取消则移除。
     */
    function update(field: keyof RouteAudience, ids: string[], checked: boolean) {
        setValue((previous) => ({
            ...previous,
            [field]: checked
                ? [...new Set([...previous[field], ...ids])]
                : previous[field].filter((id) => !ids.includes(id)),
        }));
    }

    return (
        <Modal
            open
            centered
            width={690}
            title="适用学员与排除名单"
            onCancel={close}
            cancelText="取消"
            okText="确认适用范围"
            okButtonProps={{ disabled: !preview?.value || !options }}
            onOk={() => confirm(value)}
        >
            <div className="lr-audience-body">
                {optionsError ? (
                    <Alert showIcon type="error" title={optionsError} />
                ) : !options ? (
                    <Spin />
                ) : (
                    <>
                        <details
                            className="lr-school-picker"
                            open={schoolsOpen}
                            onToggle={(event) => setSchoolsOpen(event.currentTarget.open)}
                        >
                            <summary>
                                适用学校 <small>已选 {value.school_ids.length} 所</small>
                            </summary>
                            <label className="lr-school-query">
                                搜索适用学校
                                <Input
                                    allowClear
                                    placeholder="搜索学校名称"
                                    value={schoolQuery}
                                    onChange={(event) => setSchoolQuery(event.target.value)}
                                />
                            </label>
                            <div className="lr-audience-choices">
                                {visibleSchools.map(({ id, name }) => (
                                    <Checkbox
                                        key={id}
                                        checked={value.school_ids.includes(id)}
                                        onChange={(event) => update('school_ids', [id], event.target.checked)}
                                    >
                                        {name}
                                    </Checkbox>
                                ))}
                                {!visibleSchools.length && (
                                    <span className="lr-dialog-note">没有匹配的学校，已选项仍保留。</span>
                                )}
                            </div>
                        </details>
                        <div className="lr-audience-choices" role="group" aria-label="适用身份组">
                            {options.identityGroups.map(({ id, name }) => (
                                <Checkbox
                                    key={id}
                                    checked={value.identity_group_ids.includes(id)}
                                    onChange={(event) => update('identity_group_ids', [id], event.target.checked)}
                                >
                                    {name}（身份组）
                                </Checkbox>
                            ))}
                        </div>
                        <div className="lr-student-filters">
                            <Input
                                allowClear
                                aria-label="搜索学校、姓名或账号"
                                placeholder="搜索学校、姓名或账号"
                                value={studentQuery}
                                onChange={(event) => setStudentQuery(event.target.value)}
                            />
                            <Select
                                aria-label="按学校筛选学员"
                                value={school}
                                onChange={setSchool}
                                options={[
                                    { value: '', label: '全部学校' },
                                    ...options.schools.map(({ id, name }) => ({ value: id, label: name })),
                                ]}
                            />
                        </div>
                        <div className="lr-audience-choices">
                            <Button
                                size="small"
                                disabled={!visibleStudents.length}
                                onClick={() =>
                                    update(
                                        'included_student_ids',
                                        visibleStudents.map(({ id }) => id),
                                        true,
                                    )
                                }
                            >
                                指定当前筛选学员
                            </Button>
                            <Button
                                size="small"
                                disabled={!visibleStudents.length}
                                onClick={() =>
                                    update(
                                        'excluded_student_ids',
                                        visibleStudents.map(({ id }) => id),
                                        true,
                                    )
                                }
                            >
                                排除当前筛选学员
                            </Button>
                            <Button
                                size="small"
                                onClick={() =>
                                    setValue((previous) => ({
                                        ...previous,
                                        included_student_ids: [],
                                        excluded_student_ids: [],
                                    }))
                                }
                            >
                                清空指定／排除
                            </Button>
                        </div>
                        <div className="lr-audience-impact" role="status">
                            {preview?.value ? (
                                <>
                                    预计影响 {preview.value.matchedStudentIds.length} 位学员：
                                    {studentNames(preview.value.matchedStudentIds, options)}
                                    {preview.value.excludedStudentIds.length > 0 && (
                                        <>；排除优先：{studentNames(preview.value.excludedStudentIds, options)}</>
                                    )}
                                </>
                            ) : (
                                (preview?.error ?? '正在计算预计影响…')
                            )}
                        </div>
                        <div className="lr-audience-table" tabIndex={0} role="region" aria-label="候选学员名单">
                            <table>
                                <thead>
                                    <tr>
                                        <th scope="col">学员／账号</th>
                                        <th scope="col">学校</th>
                                        <th scope="col">指定适用</th>
                                        <th scope="col">排除</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visibleStudents.map(({ id, name, account, school_id }) => (
                                        <tr key={id}>
                                            <td>
                                                {name}
                                                <br />
                                                <small>{account}</small>
                                            </td>
                                            <td>{schoolName(school_id)}</td>
                                            <td>
                                                <Checkbox
                                                    aria-label={'指定' + name}
                                                    checked={value.included_student_ids.includes(id)}
                                                    onChange={(event) =>
                                                        update('included_student_ids', [id], event.target.checked)
                                                    }
                                                />
                                            </td>
                                            <td>
                                                <Checkbox
                                                    aria-label={'排除' + name}
                                                    checked={value.excluded_student_ids.includes(id)}
                                                    onChange={(event) =>
                                                        update('excluded_student_ids', [id], event.target.checked)
                                                    }
                                                />
                                            </td>
                                        </tr>
                                    ))}
                                    {!visibleStudents.length && (
                                        <tr>
                                            <td colSpan={4}>没有匹配的学员</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </div>
        </Modal>
    );
}

/**
 * 检查已发布路线的学员匹配情况，并记录人工核对反馈。
 *
 * 逐个已发布路线调用 repo.previewAudience 取命中标识；没有任何命中时界面以首条已发布路线
 * 作为演示兜底，因此结果只供人工核对。切换到反馈视图会用另一份弹窗内容替换检查表格。
 *
 * @param props 已发布路线、样例选项、本地仓储、关闭与反馈回调。
 */
export function AudienceMatchCheck({
    routes,
    repo,
    options,
    optionsError,
    close,
    onFeedback,
}: AudienceData & {
    routes: RouteRecord[];
    onFeedback: (studentId: string, text: string) => void;
}) {
    // 每个元素保存一条已发布路线的名称与命中学员标识，渲染时再按学员反查所属路线。
    const [result, setResult] = useState<Result<{ name: string; ids: string[] }[]>>();
    const [feedback, setFeedback] = useState(false);
    const [studentId, setStudentId] = useState<string>();
    const [note, setNote] = useState('');
    useEffect(() => {
        // active 标记丢弃依赖变化或卸载后才返回的请求结果。
        let active = true;
        // 草稿不参与匹配，只有已发布内容代表当前生效的路线。
        const published = routes.flatMap(({ published }) => (published ? [published] : []));
        void Promise.all(
            published.map(async ({ name, audience }) => ({
                name,
                ids: (await repo.previewAudience(audience)).matchedStudentIds,
            })),
        ).then(
            (value) => {
                if (active) setResult({ value });
            },
            () => {
                if (active) setResult({ error: '无法读取已发布路线的匹配结果。' });
            },
        );
        return () => {
            active = false;
        };
    }, [repo, routes]);

    if (feedback)
        return (
            <Modal
                open
                centered
                title="记录错配反馈"
                onCancel={() => setFeedback(false)}
                cancelText="返回检查"
                okText="记录本地反馈"
                okButtonProps={{ disabled: !studentId || !note.trim() }}
                onOk={() => {
                    if (studentId && note.trim()) onFeedback(studentId, note.trim());
                }}
            >
                <div className="lr-dialog-fields">
                    <label className="lr-select-field">
                        学员
                        <Select
                            aria-label="学员"
                            options={options?.students.map(({ id, name, account }) => ({
                                value: id,
                                label: name + ' / ' + account,
                            }))}
                            value={studentId}
                            onChange={setStudentId}
                        />
                    </label>
                    <label className="lr-select-field">
                        需要核对的问题
                        <Input.TextArea
                            value={note}
                            onChange={(event) => setNote(event.target.value)}
                            placeholder="描述预期路线及当前错配情况"
                            rows={3}
                        />
                    </label>
                </div>
            </Modal>
        );

    const matched = result?.value;
    return (
        <Modal
            open
            centered
            width={690}
            title="发布路线匹配检查"
            onCancel={close}
            footer={[
                <Button key="close" onClick={close}>
                    关闭
                </Button>,
                <Button key="feedback" disabled={!options?.students.length} onClick={() => setFeedback(true)}>
                    记录错配反馈
                </Button>,
            ]}
        >
            <p className="lr-dialog-note">
                按当前已发布的样例计算。未匹配时以首条已发布路线作为演示兜底，检查结果仅供人工核对。
            </p>
            {optionsError || result?.error ? (
                <Alert showIcon type="error" title={optionsError || result?.error} />
            ) : options && matched ? (
                <div className="lr-audience-table" role="region" aria-label="已发布路线匹配结果" tabIndex={0}>
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">姓名</th>
                                <th scope="col">学校</th>
                                <th scope="col">路线</th>
                                <th scope="col">检查结果</th>
                            </tr>
                        </thead>
                        <tbody>
                            {options.students.map((student) => {
                                // 同一学员可能被多条路线命中，先收集再按命中数量区分检查结果。
                                const matches = matched.filter(({ ids }) => ids.includes(student.id));
                                const name = matches[0]?.name ?? matched[0]?.name ?? '暂无默认路线';
                                const status =
                                    matches.length > 1
                                        ? '多条路线匹配，请人工核对'
                                        : matches.length
                                          ? '匹配正常'
                                          : matched.length
                                            ? '未匹配，使用默认路线兜底'
                                            : '未匹配，暂无已发布路线';
                                return (
                                    <tr key={student.id}>
                                        <td>{student.name}</td>
                                        <td>
                                            {options.schools.find(({ id }) => id === student.school_id)?.name ??
                                                '未登记学校'}
                                        </td>
                                        <td>{name}</td>
                                        <td>
                                            {status}
                                            {matches.length > 1 && (
                                                <small className="lr-match-names">
                                                    {matches.map((route) => route.name).join('、')}
                                                </small>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                            {!options.students.length && (
                                <tr>
                                    <td colSpan={4}>暂无样例学员</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            ) : (
                <Spin />
            )}
        </Modal>
    );
}
