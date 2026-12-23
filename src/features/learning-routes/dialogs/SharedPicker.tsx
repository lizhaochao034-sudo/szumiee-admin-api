// 从共享课程库选择课程。
import { listCourseVersions, type Version } from '../../learning-data/sharedCourseVersions';
import { Button, Checkbox, Empty, Input, Modal, Select, Spin } from 'antd';
import { useEffect, useState } from 'react';
import type { CourseRecord, CourseRef } from '../../learning-data/types';
import { ChapterCount } from '../arrangement/ChapterCount';

export function SharedPicker({
    target,
    courses,
    used,
    create,
    cancel,
    add,
}: {
    target: string;
    courses: CourseRecord[];
    used: Set<string>;
    create?: (resume: (id?: string) => void) => void;
    cancel: () => void;
    add: (refs: CourseRef[]) => void;
}) {
    const [paused, pause] = useState(false);
    const [query, search] = useState('');
    const [checked, check] = useState<string[]>([]);
    const [choice, choose] = useState<Record<string, string>>({});
    const [versions, update] = useState<Record<string, Version[]>>({});
    const [retry, reload] = useState(0);
    const [failed, fail] = useState(false);
    const [loaded, markLoaded] = useState<string>();
    const active = courses.filter((item) => item.databaseStatus === 'active' && item.databaseContent);
    const key = JSON.stringify(active.map((c) => c.course_id));
    const requestId = key + ':' + retry;
    const loading = loaded !== requestId;
    useEffect(() => {
        const ctl = new AbortController();
        const queue = JSON.parse(key) as string[];
        const result: Record<string, Version[]> = {};
        async function worker() {
            while (!ctl.signal.aborted) {
                const id = queue.shift();
                if (!id) return;
                try {
                    result[id] = (await listCourseVersions(id, ctl.signal)).sort(
                        (a, b) => b.version_number - a.version_number,
                    );
                } catch {
                    if (!ctl.signal.aborted) fail(true);
                }
            }
        }

        void Promise.all([worker(), worker(), worker()]).then(() => {
            if (!ctl.signal.aborted) {
                update(result);
                markLoaded(requestId);
            }
        });
        return () => ctl.abort();
    }, [key, requestId]);
    const current = (id: string) => versions[id]?.find((v) => v.version_id === choice[id]) ?? versions[id]?.[0];
    const rows = active.filter(
        (c) => current(c.course_id) && c.databaseContent?.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
    const refs: CourseRef[] = checked.flatMap((id) => {
        const version = current(id);
        return !version || used.has(id)
            ? []
            : [
                  {
                      course_id: id,
                      version: 0,
                      prerequisite_id: null,
                      sharedVersionId: version.version_id,
                      sharedVersionNumber: version.version_number,
                      sharedVersionName: version.name,
                  },
              ];
    });
    const ready = !loading && refs.length > 0 && refs.length === checked.length;
    if (paused) return null;
    return (
        <Modal
            open
            centered
            width={900}
            rootClassName="lr-pick"
            title="从课程库添加课程"
            onCancel={cancel}
            cancelText="取消"
            okText="添加所选课程"
            okButtonProps={{ disabled: !ready }}
            onOk={() => {
                if (ready) add(refs);
            }}
        >
            <div className="lr-pick-head">
                <strong>{target}</strong>
                {create && (
                    <Button
                        onClick={() => {
                            pause(true);
                            create((id) => {
                                pause(false);
                                if (id) {
                                    search('');
                                    check((ids) => [...new Set([...ids, id])]);
                                }
                            });
                        }}
                    >
                        新建课程
                    </Button>
                )}
            </div>
            <p>引用课程可用版本，课程内容共享，路线安排独立。同一路线不可重复添加。</p>
            <Input
                allowClear
                aria-label="搜索课程名称"
                placeholder="搜索课程名称"
                value={query}
                onChange={(e) => search(e.target.value)}
            />
            {failed && (
                <Button
                    onClick={() => {
                        fail(false);
                        reload(retry + 1);
                    }}
                >
                    部分版本读取失败，点击重试
                </Button>
            )}
            <div className="lr-pick-list">
                {loading ? (
                    <Spin />
                ) : rows.length ? (
                    rows.map((c) => {
                        const id = c.course_id,
                            v = current(id)!,
                            name = c.databaseContent!.name,
                            exists = used.has(id);
                        return (
                            <div key={id} className="lr-pick-row">
                                <Checkbox
                                    disabled={exists}
                                    checked={checked.includes(id)}
                                    onChange={(e) =>
                                        check(e.target.checked ? [...checked, id] : checked.filter((k) => k !== id))
                                    }
                                >
                                    <strong>{name}</strong>
                                    <small>
                                        v{v.version_number} ·{' '}
                                        <ChapterCount key={v.version_id} id={id} version={v.version_id} />
                                    </small>
                                </Checkbox>
                                {!exists && (versions[id]?.length ?? 0) > 1 && (
                                    <Select
                                        aria-label={'选择发布版本 ' + name}
                                        size="small"
                                        value={v.version_id}
                                        options={versions[id]?.map((x) => ({
                                            value: x.version_id,
                                            label: 'v' + x.version_number,
                                        }))}
                                        onChange={(value) => choose({ ...choice, [id]: value })}
                                    />
                                )}
                                <span className={exists ? 'lr-in-route' : 'lr-reuse'}>
                                    {exists ? '已在本路线' : '可复用'}
                                </span>
                            </div>
                        );
                    })
                ) : (
                    <Empty description="暂无匹配的可用课程" />
                )}
            </div>
        </Modal>
    );
}
