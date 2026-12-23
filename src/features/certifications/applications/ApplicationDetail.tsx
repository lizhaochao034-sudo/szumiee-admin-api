// 展示申请详情及审核历史。
import { Button } from 'antd';
import { isReviewable, type Detail } from '../applicationDetail';
import { statuses, formatDate, auditActions } from './model';

export function ApplicationDetail({ record, open }: { record: Detail; open: (id: string) => void }) {
    const name = record['name'] || '姓名未提供';
    const account = record['username'] || record['account_id'];
    const refs = record['material_refs'] ?? [];
    const courses = record['course_evidence'] ?? [];
    const missing = '—';
    const previous = record['previous_application_id'];
    const minister = record['department_review'];
    const admin = record['admin_review'];
    const audit = record['final_review_audit'];
    const rejection = record['rejection'];
    const status = isReviewable(record) ? '待管理员终审' : statuses[record['status']] || record['status'];
    const finalStatus = audit ? auditActions[audit['action']] || audit['action'] : status;

    return (
        <div className="cert-detail-grid">
            <article className="cert-detail-card">
                <header className="cert-detail-identity">
                    <div className="cert-application-person">
                        <span aria-hidden="true">{(record['name'] || account).slice(-2)}</span>
                        <div>
                            <strong>{name}</strong>
                            <small>{account}</small>
                        </div>
                    </div>
                    <div>
                        <small>认定等级</small>
                        <strong>{record['level']}工程师</strong>
                    </div>
                    <span className="cert-application-tag" data-tone={record['status']}>
                        {status}
                    </span>
                </header>
                <p className="cert-detail-note">
                    {courses.length
                        ? isReviewable(record)
                            ? '部长初审已通过，可进行最终审核。'
                            : '以下为本次申请关联的课程与大作业汇报记录。'
                        : '暂无申请级课程明细，可核对已登记的材料引用。'}
                </p>
                <h2>当前阶段课程与大作业汇报</h2>
                <div className="cert-table-wrap">
                    <table aria-label="本次申请的课程与大作业汇报">
                        <thead>
                            <tr>
                                <th scope="col">课程</th>
                                <th scope="col">学习完成情况</th>
                                <th scope="col">汇报结果</th>
                                <th scope="col">汇报审核助教</th>
                                <th scope="col">授课助教</th>
                                <th scope="col">课程达标</th>
                            </tr>
                        </thead>
                        <tbody>
                            {courses.length
                                ? courses.map((course, index) => (
                                      <tr key={index}>
                                          <th scope="row">{course['course_name'] || missing}</th>
                                          <td>{course['learning_status'] || missing}</td>
                                          <td>{course['report_result'] || missing}</td>
                                          <td>{course['report_reviewer'] || missing}</td>
                                          <td>{course['teaching_assistant'] || missing}</td>
                                          <td>{course['qualification'] || missing}</td>
                                      </tr>
                                  ))
                                : refs.map((ref) => (
                                      <tr key={JSON.stringify(ref)}>
                                          <th scope="row">
                                              课程编号 {ref['course_id']}
                                              <small>作业提交编号 {ref['submission_id']}</small>
                                          </th>
                                          {Array.from({ length: 5 }, (_, index) => (
                                              <td key={index}>{missing}</td>
                                          ))}
                                      </tr>
                                  ))}
                            {!courses.length && !refs.length && (
                                <tr>
                                    <td colSpan={6}>本次申请暂无课程与作业记录。</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
                <h2>申请办理状态</h2>
                <ol className="cert-detail-steps">
                    <li>
                        <strong>学员提交认定申请</strong>
                        <span>{formatDate(record['submitted_at_ms'])}</span>
                    </li>
                    <li>
                        <strong>培训部部长初审</strong>
                        <span>
                            {minister
                                ? minister['reviewer_name'] + ' · ' + formatDate(minister['at_ms'])
                                : '暂无可读取的初审记录'}
                        </span>
                    </li>
                    <li>
                        <strong>管理员终审</strong>
                        <span>{finalStatus}</span>
                        {(audit || admin) && (
                            <span>
                                {audit?.['reviewer_name'] || admin?.['reviewer_name']}
                                {' · '}
                                {formatDate(audit?.['reviewed_at_ms'] ?? admin?.['at_ms'])}
                            </span>
                        )}
                    </li>
                </ol>
            </article>
            <aside className="cert-detail-card" aria-label="申请与审核信息">
                <h2>申请与审核信息</h2>
                <dl className="cert-detail-facts">
                    <dt>学员</dt>
                    <dd>
                        {name} · {account}
                    </dd>
                    <dt>学校</dt>
                    <dd>{record['school'] || missing}</dd>
                    <dt>申请所属部门或教室</dt>
                    <dd>{missing}</dd>
                    <dt>所属教室助教</dt>
                    <dd>{missing}</dd>
                    <dt>申请编号</dt>
                    <dd>{record['application_id']}</dd>
                    <dt>提交时间</dt>
                    <dd>{formatDate(record['submitted_at_ms'])}</dd>
                    <dt>部长初审</dt>
                    <dd>{minister?.['reviewer_name'] || missing}</dd>
                    <dt>认定状态</dt>
                    <dd>{status}</dd>
                    {(audit?.['reason'] || rejection?.['reason']) && (
                        <>
                            <dt>审核原因</dt>
                            <dd>{audit?.['reason'] || rejection?.['reason']}</dd>
                        </>
                    )}
                    {rejection && (
                        <>
                            <dt>退回／驳回记录</dt>
                            <dd>
                                {rejection['operator_id']} · {formatDate(rejection['at_ms'])}
                            </dd>
                        </>
                    )}
                </dl>
                {!!audit?.['supplement_items']?.length && (
                    <>
                        <h3>补充要求</h3>
                        <ul>
                            {audit['supplement_items'].map(({ field, description }, index) => (
                                <li key={index}>
                                    {field} · {description}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
                {previous && <Button onClick={() => open(previous)}>查看前序申请</Button>}
            </aside>
        </div>
    );
}
