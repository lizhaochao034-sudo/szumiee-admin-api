/**
 * @fileoverview 创建共享课程及有序章节目录。
 *
 * 提交 POST /api/auth/learning/courses，后端实现位于 app/learning/courses.py；
 * 期次固定取 sharedCoursePeriod，名称长度、等级与章节数量上限来自
 * learning-data/sharedCourseRepository.ts 的共享配置。
 */

import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, Select, Space } from 'antd';
import { useEffect, useRef, useState } from 'react';
import {
    sharedCourseLevels,
    sharedCourseLimits,
    sharedCoursePeriod,
    type courseCreation,
    type SharedCourseCreate,
    type SharedCourseDetail,
} from '../learning-data/sharedCourseRepository';

/** 表单字段；期次不进入表单，提交时统一填入 sharedCoursePeriod。 */
type FormValues = Omit<SharedCourseCreate, 'period'>;

/**
 * 创建共享课程及初始章节目录，失败时保留输入供修正。
 *
 * 创建成功后把服务端返回的课程详情交给 onCreated，由工作区切换到新课程详情。
 *
 * @param props 关闭弹窗及接收已创建课程详情的回调。
 */
export default function SharedCourseCreateForm({
    onCancel,
    onCreated,
    creation,
    stageId,
}: {
    creation: ReturnType<typeof courseCreation>;
    stageId: string;
    onCancel: () => void;
    onCreated: (course: SharedCourseDetail) => void;
}) {
    const [form] = Form.useForm<FormValues>();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const submitting = useRef(false);
    const mounted = useRef(false);
    // 请求返回时组件可能已卸载，用 ref 阻止对已卸载的表单写状态。
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    /**
     * 提交通过校验的课程，并把服务端结果交给工作区定位详情。
     *
     * 提交锁在请求发出前同步置位，避免回车与点击重复创建；组件卸载后不再回写状态。
     *
     * @param values 名称、等级、简介与有序章节。期次由共享课程配置填入。
     * @returns 请求结束并更新弹窗状态后完成的 Promise。
     */
    async function save(values: FormValues) {
        // 回车和点击可能在同一次渲染前同时触发，提交锁必须立即生效。
        if (submitting.current) return;
        submitting.current = true;
        setSaving(true);
        setError('');
        try {
            const course = await creation.create(
                {
                    require_course_version: true,
                    name: values.name.trim(),
                    description: values.description?.trim() || null,
                    level: values.level,
                    period: sharedCoursePeriod,
                    chapters: values.chapters.map(({ name }) => ({ name: name.trim() })),
                },
                stageId,
            );
            if (mounted.current) onCreated(course);
        } catch (issue) {
            if (mounted.current) setError(issue instanceof Error ? issue.message : '共享课程保存失败。');
        } finally {
            submitting.current = false;
            if (mounted.current) setSaving(false);
        }
    }

    return (
        <Modal
            title="新增课程"
            open
            okText="创建课程"
            cancelText="取消"
            width={680}
            confirmLoading={saving}
            cancelButtonProps={{ disabled: saving }}
            closable={!saving}
            keyboard={!saving}
            mask={{ closable: false }}
            onOk={() => form.submit()}
            onCancel={() => {
                if (!submitting.current) onCancel();
            }}
        >
            {error && <Alert showIcon type="error" title={error} style={{ marginBottom: 16 }} />}
            <Form<FormValues>
                name="shared-course-create"
                form={form}
                layout="vertical"
                disabled={saving}
                initialValues={{ chapters: [] }}
                onFinish={save}
            >
                <Form.Item
                    label="课程名称"
                    name="name"
                    rules={[{ required: true, whitespace: true, message: '请输入课程名称。' }]}
                >
                    <Input maxLength={sharedCourseLimits.name} autoFocus />
                </Form.Item>
                <Form.Item label="课程等级" name="level" rules={[{ required: true, message: '请选择课程等级。' }]}>
                    <Select placeholder="选择等级" options={sharedCourseLevels.map((value) => ({ value }))} />
                </Form.Item>
                <Form.Item label="适用期次">
                    <span>{sharedCoursePeriod}</span>
                </Form.Item>
                <Form.Item label="课程简介" name="description">
                    <Input.TextArea rows={3} maxLength={sharedCourseLimits.description} showCount />
                </Form.Item>
                <Form.List name="chapters">
                    {(fields, { add, remove, move }) => (
                        <>
                            <Space style={{ marginBottom: 12 }}>
                                <strong>章节目录</strong>
                                <Button
                                    icon={<PlusOutlined />}
                                    disabled={saving || fields.length >= sharedCourseLimits.chapters}
                                    onClick={() => add({ name: '' })}
                                >
                                    新增章节
                                </Button>
                            </Space>
                            {fields.map(({ key, name }, index) => (
                                <Space key={key} align="start" wrap>
                                    <Form.Item
                                        label={'第 ' + (index + 1) + ' 章'}
                                        name={[name, 'name']}
                                        rules={[{ required: true, whitespace: true, message: '请输入章节名称。' }]}
                                    >
                                        <Input maxLength={sharedCourseLimits.name} placeholder="章节名称" />
                                    </Form.Item>
                                    <Space style={{ marginTop: 30 }}>
                                        <Button
                                            aria-label={'上移第 ' + (index + 1) + ' 章'}
                                            icon={<ArrowUpOutlined />}
                                            disabled={saving || index === 0}
                                            onClick={() => move(index, index - 1)}
                                        />
                                        <Button
                                            aria-label={'下移第 ' + (index + 1) + ' 章'}
                                            icon={<ArrowDownOutlined />}
                                            disabled={saving || index === fields.length - 1}
                                            onClick={() => move(index, index + 1)}
                                        />
                                        <Button
                                            data-admin-remove
                                            aria-label={'移除第 ' + (index + 1) + ' 章'}
                                            icon={<DeleteOutlined />}
                                            disabled={saving}
                                            onClick={() => remove(index)}
                                        />
                                    </Space>
                                </Space>
                            ))}
                        </>
                    )}
                </Form.List>
            </Form>
        </Modal>
    );
}
