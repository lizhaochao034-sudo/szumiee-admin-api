// 课程章节计数。
import { readCourseVersion } from '../../learning-data/sharedCourseVersions';
import { useEffect, useState } from 'react';

export function ChapterCount({ id, version }: { id: string; version: string }) {
    const [count, setCount] = useState<string>('读取中');
    useEffect(() => {
        const ctl = new AbortController();
        readCourseVersion(id, version, ctl.signal)
            .then((detail) => {
                if (!ctl.signal.aborted) setCount(detail.chapters.length + '章');
            })
            .catch(() => {
                if (!ctl.signal.aborted) setCount('章数暂不可用');
            });
        return () => ctl.abort();
    }, [id, version]);
    return <>{count}</>;
}
