import { Alert, Select } from 'antd';
import { useEffect, useState } from 'react';
import { listCourseVersions, type Version } from '../learning-data/sharedCourseVersions';

export default function RouteCourseVersionPicker({
    courseId,
    value,
    onChange,
}: {
    courseId: string;
    value?: Version;
    onChange: (version?: Version) => void;
}) {
    const [result, setResult] = useState<{ versions?: Version[]; error?: string }>();
    useEffect(() => {
        const controller = new AbortController();
        void listCourseVersions(courseId, controller.signal)
            .then((versions) => {
                if (!controller.signal.aborted) setResult({ versions });
            })
            .catch((error: Error) => {
                if (!controller.signal.aborted) setResult({ error: error.message });
            });
        return () => controller.abort();
    }, [courseId]);

    const versions = result?.versions ?? [];
    return (
        <>
            {result?.error && <Alert type="error" showIcon title={result.error} />}
            {result?.versions?.length === 0 && <Alert type="info" showIcon title="请先在课程编辑中发布可用版本。" />}
            <Select
                aria-label="选择发布版本"
                placeholder="选择发布版本"
                loading={!result}
                value={value?.version_id}
                disabled={versions.length === 0}
                options={versions.map((version) => ({
                    value: version.version_id,
                    label: 'v' + version.version_number + ' · ' + version.name,
                }))}
                onChange={(id) => onChange(versions.find((version) => version.version_id === id))}
            />
        </>
    );
}
