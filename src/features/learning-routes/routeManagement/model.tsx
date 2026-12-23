// 共享路线工作区参数和操作状态。
import type { ReactNode } from 'react';
import type { CourseRecord, LearningSnapshot, RouteContent, RouteRecord } from '../../learning-data/types';

/**
 * 共享路线工作区的输入契约。
 *
 * snapshot 只提供路线与课程摘要，完整内容经 loadRoute 补齐；detailPending 与 detailError
 * 由调用方维护，用于在详情未就绪时阻止编辑、草稿预览与发布。sharedDraftActions 缺席即只读。
 */
export type SharedRouteManagementProps = {
    snapshot: LearningSnapshot;
    onDirty: (dirty: boolean) => void;
    onCourseSaving?: (saving: boolean) => void;
    newCourseActions?: (cancel: () => void) => ReactNode;
    headerActions?: ReactNode;
    sharedDraftActions?: {
        create: (content: RouteContent) => Promise<RouteRecord>;
        save: (
            id: string,
            content: RouteContent,
            expectedUpdatedAt: string,
            persistedStageIds: ReadonlySet<string>,
        ) => Promise<RouteRecord>;
    };
    selectedRouteId?: string;
    onSelectRoute?: (id: string) => void;
    canCreateCourse?: boolean;
    onOpenSharedCourse?: (target: { courseId: string; routeId: string; versionId?: string }) => void;
    onEditSharedChapter?: (target: { courseId: string; chapterId: string; routeId: string }) => void;
    detailPending?: boolean;
    detailError?: string;
    retryDetail?: () => void;
    loadRoute?: (routeId: string, signal: AbortSignal) => Promise<RouteRecord>;
    loadCourse?: (courseId: string, signal: AbortSignal) => Promise<CourseRecord>;
};

/** 服务端草稿的编辑状态，expectedUpdatedAt 用于保存时的并发校验。 */
export type Editor = { id: string; initial: RouteContent; content: RouteContent; expectedUpdatedAt: string };

/** 只读预览弹窗的标题与内容。 */
export type Preview = { title: string; content: RouteContent };

/** 正在进行的写操作，用于按钮 loading 与全局禁用。 */
export type Operation = 'draft' | 'publish' | 'create';
