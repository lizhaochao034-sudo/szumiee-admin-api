// 按原权限读取和展示认定材料。
import { useApplicationDetail, type Application } from '../applicationDetail';
import { Status } from '../panels';
import { statuses } from './model';

export function Evidence({
    item,
    result,
    retry,
}: {
    item: Application;
    result: ReturnType<typeof useApplicationDetail>;
    retry: () => void;
}) {
    return (
        <article>
            <strong>
                {item['name'] || item['account_id']} · {item['level']}
            </strong>
            <p>
                {item['application_id']} · {statuses[item['status']]}
            </p>
            <Status ready={!!result.data} error={result.error} refresh={retry} />
            {result.data && (
                <p>
                    课程及作业引用{' '}
                    {result.data['material_refs']?.map((r) => r['course_id'] + ' / ' + r['submission_id']).join('、') ||
                        '暂无可用材料关联'}
                    {' · 初审人 '}
                    {result.data['department_review']?.['reviewer_name'] || '暂无记录'}
                </p>
            )}
        </article>
    );
}
