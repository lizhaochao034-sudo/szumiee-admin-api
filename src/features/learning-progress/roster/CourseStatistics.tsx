// 课程统计、进度条与明细展示。
import { Button } from 'antd';
import type { CourseEntry, CourseStat } from '../progressRosterData';
import styles from '../ProgressRoster.module.css';
import { countLabels, ratioText } from './statisticsModel';

export function Track({ value, label }: { value: number | null; label: string }) {
    return (
        <span
            className={styles.track}
            data-progress={value === null ? 'unknown' : value === 100 ? 'done' : value === 0 ? 'empty' : 'active'}
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={value ?? undefined}
            aria-valuetext={value === null ? '暂无进度' : undefined}
        >
            <span style={{ width: (value ?? 0) + '%' }} />
        </span>
    );
}

export function CourseTile({ stat, onAudit }: { stat: CourseStat; onAudit?: () => void }) {
    const counts = [stat.due.length, stat.learning.length, stat.completed.length];
    if (!onAudit)
        return (
            <article className={styles.previewCourse}>
                <div className={styles.previewTitle}>
                    <span>{stat.name}</span>
                    <strong>{ratioText(stat.ratio)}</strong>
                </div>
                <div className={styles.previewStats}>
                    {countLabels.map((label, i) => (
                        <span key={label}>
                            {label} <b>{counts[i]}</b> 人
                        </span>
                    ))}
                </div>
                <Track value={stat.ratio} label={stat.name + '完成比例'} />
            </article>
        );
    return (
        <article className={styles.course}>
            <h4>{stat.name}</h4>
            <dl>
                {countLabels.map((label, i) => (
                    <div key={label}>
                        <dt>{label}</dt>
                        <dd>
                            {counts[i]}
                            <small>人</small>
                        </dd>
                    </div>
                ))}
            </dl>
            <div className={styles.rate}>
                <span>完成比例</span>
                <Track value={stat.ratio} label={stat.name + '完成比例'} />
                <strong>{ratioText(stat.ratio)}</strong>
            </div>
            {!!stat.unknown.length && <small className={styles.unknown}>{stat.unknown.length}人进度待核对</small>}
            <Button className={styles.auditLink} type="link" onClick={onAudit}>
                核对人数与名单
            </Button>
        </article>
    );
}

export function AuditContents({ stat }: { stat: CourseStat }) {
    const categories: [string, CourseEntry[]][] = [
        ['应学', stat.due],
        ['在学', stat.learning],
        ['已学完', stat.completed],
        ['未开始／无记录', stat.notStarted],
        ['进度待核对', stat.unknown],
        ['范围内退出培训历史（不计分母）', stat.history],
    ];
    return (
        <div className={styles.audit}>
            <h2>
                {stat.stage} · {stat.name}
            </h2>
            <p>
                完成比例：
                {stat.ratio === null
                    ? '无分母，不计算'
                    : stat.completed.length + ' ÷ ' + stat.due.length + ' = ' + ratioText(stat.ratio)}
                。按人员稳定ID去重，认定或助教确认不计入进度。
            </p>
            {categories.map(([label, entries]) => (
                <section key={label}>
                    <h3>
                        {label} · {entries.length} 人
                    </h3>
                    {entries.length ? (
                        <ul>
                            {entries.map(({ learner, percent }) => (
                                <li key={learner.id}>
                                    {learner.name} · {learner.account}{' '}
                                    <small>
                                        {learner.id} · {percent === null ? '进度待核对' : percent + '%'}
                                    </small>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p>暂无人员</p>
                    )}
                </section>
            ))}
        </div>
    );
}
