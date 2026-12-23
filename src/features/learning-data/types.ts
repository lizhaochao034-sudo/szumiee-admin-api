/**
 * @fileoverview 定义学习管理界面记录及学习仓储的数据契约。
 *
 * 课程、路线、资料与受众的类型服务课程库、路线管理及其映射层
 * （sharedLearningSnapshot.ts）。字段命名沿用 /api/auth/learning 的响应结构；
 * 可选字段表示服务端可以缺省，读取方需自行兜底。
 */

/** 共享章节任务可设置的修读要求。 */
export type TaskRequirement = 'required' | 'optional';

/**
 * 章节下的学习任务。
 *
 * no 为界面排序位置，displayNo 保留共享库中的展示编号；revision 仅在共享库返回，
 * 提交修改时作为并发校验字段。共享任务的 requirement 为 null 时表示尚未设置，
 * 与 counts_toward_progress 独立。本地演示任务可缺省 revision 和 requirement。
 */
export type Task = {
    task_id: string;
    name: string;
    description: string;
    estimated_minutes: number;
    counts_toward_progress: boolean;
    requirement?: TaskRequirement | null;
    no: number;
    displayNo?: string;
    revision?: string;
};
/**
 * 课程章节，任务按 no 顺序展示。
 *
 * displayNo 是共享库的展示编号，本地演示章节只填 no；references 为章节参考资料，
 * resource_ids 指向资料库中的文件，供课程编辑器选择。
 */
export type ChapterReference = { name: string; url: string; description?: string | null };
export type ChapterLibraryMaterial = { library_file_id: string; library_content_version: number; name: string };
export type Chapter = {
    library_materials?: ChapterLibraryMaterial[];
    chapter_id: string;
    name: string;
    no: number;
    displayNo?: string;
    tasks: Task[];
    description?: string;
    references?: ChapterReference[];
    resource_ids?: string[];
};
/**
 * 课程可编辑正文，草稿与历史版本共用该结构。
 *
 * 共享库只提供当前内容，资料放在 materials 中；本地演示仓库把资料选择写在 resource_ids 中。
 * material_notes 是课程级资料说明，章节级说明由管理员保存在浏览器本地。
 */
export type CourseContent = {
    name: string;
    description: string;
    chapters: Chapter[];
    level?: string;
    cohort_ids?: string[];
    material_notes?: string;
    web_url?: string;
    disk_url?: string;
    resource_ids?: string[];
    materials?: Array<{ name: string; url: string | null }>;
};
/**
 * 课程的固定版本快照，路线按 version 引用其中一份内容。
 *
 * 保存新版本时版本号取现有最大值加一，本地演示仓库与共享库的约定一致。
 */
export type CourseVersion = { version: number; content: CourseContent };
/**
 * 课程记录，同时兼容本地课程版本与共享库当前内容。
 *
 * 本地演示仓库把内容放在 versions 与 draft；共享库映射把当前内容放在 databaseContent，
 * 并以 databaseStatus 保留服务端原始状态，界面据此判断课程能否编辑或编排。
 */
export type CourseRecord = {
    course_id: string;
    draft: CourseContent | null;
    versions: CourseVersion[];
    status?: 'active' | 'disabled';
    databaseContent?: CourseContent;
    databaseStatus?: string;
};
/** 路线里的课程引用，共享库用版本号 0 表示课程当前内容。 */
export type CourseRef = {
    course_id: string;
    version: number;
    sharedVersionId?: string;
    sharedVersionNumber?: number;
    sharedVersionName?: string;
    prerequisite_id: string | null;
};
/** 路线阶段等级的固定顺序，阶段排序与等级选择都按该顺序进行。 */
export const STAGE_LEVELS = ['初阶', '中阶', '高阶'] as const;
/** 路线阶段等级，取值限定在 STAGE_LEVELS 之内。 */
export type StageLevel = (typeof STAGE_LEVELS)[number];
/** 路线中的一个阶段，courses 按编排顺序引用课程版本，prerequisite_id 指向同阶段内先修的课程。 */
export type Stage = { stage_id: string; level: StageLevel; courses: CourseRef[] };
/**
 * 学习路线可编辑正文，草稿与已发布快照共用该结构。
 *
 * period 为适用期次，audience 缺省表示尚未限定受众，此时路线对全部学员可见。
 */
export type RouteContent = {
    name: string;
    period: string;
    description: string;
    stages: Stage[];
    audience?: RouteAudience;
};
/**
 * 路线记录，draft 为编辑中的草稿，published 为最近一次发布的快照。
 *
 * 共享库将当前编排放入 draft，用 updated_at 参与并发校验，发布快照由独立接口读取；
 * 本地演示仓库不记录 updated_at 和 databaseStatus。
 */
export type RouteRecord = {
    route_id: string;
    draft: RouteContent | null;
    published: RouteContent | null;
    updated_at?: string;
    databaseStatus?: string;
};
/** 学习工作区一次读取得到的课程与路线集合，保存后由数据层重新加载整个快照。 */
export type LearningSnapshot = { courses: CourseRecord[]; routes: RouteRecord[] };

/**
 * 资料库中的可下载文件。
 *
 * directory 用于展示归属层级，sample_text 是演示用的文件正文，下载时直接写入文件；
 * 接入真实资料库后正文需改由接口提供。
 */
export type LearningResource = {
    resource_id: string;
    name: string;
    file_name: string;
    directory: string;
    sample_text: string;
};

/**
 * 路线受众条件。
 *
 * 学校与身份为“且”关系，手动加入的学员不受这两个条件限制，排除名单优先于其他条件。
 */
export type RouteAudience = {
    school_ids: string[];
    identity_group_ids: string[];
    included_student_ids: string[];
    excluded_student_ids: string[];
};
/** 受众筛选的可选项，由演示数据或会员接口提供学校、身份与学员名单。 */
export type RouteAudienceOptions = {
    schools: Array<{ id: string; name: string }>;
    identityGroups: Array<{ id: string; name: string }>;
    students: Array<{ id: string; name: string; account: string; school_id: string; identity_group_ids: string[] }>;
};
/**
 * 受众筛选预览结果。
 *
 * matchedStudentIds 是实际生效的学员；excludedStudentIds 记录手动加入后又被排除的学员，
 * 界面借此提示设置互相冲突。
 */
export type RouteAudiencePreview = { matchedStudentIds: string[]; excludedStudentIds: string[] };

/**
 * 学习工作区的数据访问契约，界面不依赖本地存储或 HTTP 的具体实现。
 *
 * 实现见 sharedCourseRepository.ts 的 sharedLearningRepository；
 * saveCourse 与 saveRoute 的 mode 决定写入草稿还是生成版本、发布快照。
 */
export interface LearningRepository {
    load(): Promise<LearningSnapshot>;
    saveCourse(id: string, content: CourseContent, mode: 'draft' | 'version'): Promise<void>;
    listResourceOptions(): Promise<LearningResource[]>;
    loadAudienceOptions(): Promise<RouteAudienceOptions>;
    previewAudience(audience?: RouteAudience): Promise<RouteAudiencePreview>;
    setCourseDisabled(id: string, disabled: boolean): Promise<void>;
    deleteCourse(id: string): Promise<void>;
    saveRoute(id: string, content: RouteContent, mode: 'draft' | 'publish'): Promise<void>;
    deleteRoute(id: string): Promise<void>;
}
