// 将课程加入指定阶段。
import RouteCourseVersionPicker from '../RouteCourseVersionPicker';
import { type Version } from '../../learning-data/sharedCourseVersions';
import { Empty, Modal, Select } from 'antd';
import { useState } from 'react';
import type { CourseRecord, CourseRef } from '../../learning-data/types';
import { Text } from '../arrangement/RouteText';
import { versionOption } from '../arrangement/arrangementModel';

/**
 * 从课程目录选择要追加的引用。
 * 共享课程使用无固定版本的引用，本地课程必须选择已保存的固定版本。
 *
 * @param props 目标阶段、可添加课程、模式与表单回调。
 * @returns 添加课程的弹窗。
 */
export function AddCourseDialog({
    stage,
    courses,
    shared,
    onCancel,
    add,
}: {
    stage: string;
    courses: CourseRecord[];
    shared: boolean;
    onCancel: () => void;
    add: (ref: CourseRef) => void;
}) {
    const [courseId, setCourseId] = useState<string>();
    const [version, setVersion] = useState<number>();
    const record = courses.find((item) => item.course_id === courseId);
    const versions = record?.versions.slice().sort((left, right) => right.version - left.version) ?? [];
    const [published, setPublished] = useState<Version>();
    const chosenVersion = shared
        ? published
            ? 0
            : undefined
        : versions.find((item) => item.version === version)?.version;

    return (
        <Modal
            open
            className="lr-add-course"
            title={'从课程库添加 · ' + stage}
            onCancel={onCancel}
            cancelText="取消"
            okText="添加到草稿"
            okButtonProps={{ disabled: !record || chosenVersion === undefined }}
            onOk={() => {
                if (record && chosenVersion !== undefined)
                    add({
                        course_id: record.course_id,
                        version: chosenVersion,
                        prerequisite_id: null,
                        sharedVersionId: published?.version_id,
                        sharedVersionNumber: published?.version_number,
                        sharedVersionName: published?.name,
                    });
            }}
        >
            {courses.length ? (
                <div className="lr-dialog-fields">
                    <div className="lr-select-field">
                        <Text>课程</Text>
                        <Select
                            aria-label="选择课程"
                            showSearch={{ optionFilterProp: 'label' }}
                            placeholder="选择课程库中的课程"
                            value={courseId}
                            options={courses.map((item) => ({
                                value: item.course_id,
                                label:
                                    (shared
                                        ? item.databaseContent?.name
                                        : item.versions.reduce((latest, next) =>
                                              latest.version > next.version ? latest : next,
                                          ).content.name) || item.course_id,
                            }))}
                            onChange={(id) => {
                                setCourseId(id);
                                setVersion(undefined);
                                setPublished(undefined);
                            }}
                        />
                    </div>
                    {shared && record && (
                        <RouteCourseVersionPicker
                            key={record.course_id}
                            courseId={record.course_id}
                            value={published}
                            onChange={setPublished}
                        />
                    )}
                    {!shared && (
                        <div className="lr-select-field">
                            <Text>固定版本</Text>
                            <Select
                                aria-label="选择固定版本"
                                disabled={!record}
                                placeholder="选择要引用的已保存版本"
                                value={version}
                                options={versions.map(versionOption)}
                                onChange={setVersion}
                            />
                        </div>
                    )}
                </div>
            ) : (
                <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                        shared
                            ? '暂无可添加的课程。每条路线只能引用同一课程一次。'
                            : '暂无可添加的课程。课程须有可用版本，且每条路线只能引用一次。'
                    }
                />
            )}
        </Modal>
    );
}
