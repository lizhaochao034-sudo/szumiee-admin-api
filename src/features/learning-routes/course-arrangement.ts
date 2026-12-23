/**
 * @fileoverview 试排课程位置、校验先修依赖并生成可原子应用的路线草稿转换。
 *
 * 纯函数模块，不持有状态也不访问仓储：RouteArrangement 用 prerequisiteOptions 生成
 * 前置候选，用 planArrangement 取得校验结果与 ArrangementTransform，再由外层草稿
 * 状态应用转换。前置规则与 ../learning-data/validation.ts 的 validateRoute 一致
 * （前置必须排在当前课程之前），但允许逐条修复现有草稿中已经存在的非法依赖，
 * 只拒绝本次调整新引入的非法关系。
 */

import type { CourseRef, RouteContent, Stage } from '../learning-data/types';

/** 一次编排提交的字段；order 保留用户输入的原文，以便提示非法值。 */
export type ArrangementFields = { stageId: string; order: string; prerequisiteId: string | null };
/** 把编排结果合并进路线内容的纯函数，调用方据此原子更新草稿。 */
export type ArrangementTransform = (content: RouteContent) => RouteContent;

/**
 * 试排目标课程的位置及前置关系。
 *
 * 先按 course_id 定位课程当前所在阶段，再从来源与目标阶段中同时剔除该引用，
 * 最后按从 1 开始的位置插入目标阶段。来源即目标时也是先删后插，所以「向后移动」
 * 按移除后的序号计算。找不到来源、目标阶段或位置越界时返回 null。
 *
 * @param stages 按路线展示顺序排列的阶段。
 * @param courseId 正在调整的现有课程。
 * @param fields 目标阶段和前置关系。
 * @param order 已解析的从 1 开始的位置。
 * @returns 试排后的阶段；无法定位课程或位置超限时为 null。
 */
function placeCourse(stages: Stage[], courseId: string, fields: ArrangementFields, order: number): Stage[] | null {
    const source = stages.find((stage) => stage.courses.some((ref) => ref.course_id === courseId));
    const selected = source?.courses.find((ref) => ref.course_id === courseId);
    const destination = stages.find((stage) => stage.stage_id === fields.stageId);
    if (!source || !selected || !destination || order > arrangementCount(destination, courseId)) return null;

    return stages.map((stage) => {
        if (stage !== source && stage !== destination) return stage;
        const courses = stage.courses.filter((ref) => ref.course_id !== courseId);
        if (stage === destination)
            courses.splice(order - 1, 0, { ...selected, prerequisite_id: fields.prerequisiteId });
        return { ...stage, courses };
    });
}

/**
 * 计算课程在目标阶段可插入的位置上限。
 *
 * 目标阶段已包含该课程时先扣除自身再 +1，得到的是「移除后列表」的 1-based 上限，
 * 与 placeCourse 的插入语义一致；输入框的 max 与越界校验都用这个值。
 *
 * @param stage 将接收该课程的阶段。
 * @param courseId 需要从目标阶段扣除的课程标识。
 * @returns 可选的最大位置，从 1 开始。
 */
export function arrangementCount(stage: Stage, courseId: string): number {
    return stage.courses.filter((ref) => ref.course_id !== courseId).length + 1;
}

/**
 * 试排课程后，按整条路线的顺序给出可选前置课程。
 *
 * 取试排结果中排在目标课程之前的全部引用；位置不合法或课程无法定位时返回空数组，
 * 界面据此隐藏候选，并把已选值标为「位置无效」。
 *
 * @param stages 当前草稿的阶段。
 * @param courseId 正在调整的课程标识。
 * @param fields 目标位置及前置课程。
 * @returns 可作为前置的课程引用，顺序与路线展示顺序一致。
 */
export function prerequisiteOptions(stages: Stage[], courseId: string, fields: ArrangementFields): CourseRef[] {
    const order = parseOrder(fields.order);
    const planned = order === null ? null : placeCourse(stages, courseId, fields, order);
    const refs = planned?.flatMap((stage) => stage.courses) ?? [];
    return planned
        ? refs.slice(
              0,
              refs.findIndex((ref) => ref.course_id === courseId),
          )
        : [];
}

/**
 * 把输入框的字符串解析成合法位置。
 *
 * 先要求整串都是数字，再要求是正的安全整数，避免 1e3、-1、1.5 被 Number 静默接受；
 * 不合法时返回 null，由调用方转成 order 错误。
 *
 * @param value 用户输入的顺序字符串。
 * @returns 正的安全整数；输入不合规时为 null。
 */
function parseOrder(value: string): number | null {
    const order = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(order) && order > 0 ? order : null;
}

/**
 * 收集前置关系未指向更早课程的引用标识。
 *
 * 按路线顺序单次扫描，只有已经出现过的课程才能作为前置。返回的集合会与调整前的
 * 结果比较，用于区分「本次调整引入的问题」与「草稿里原本就有的问题」。
 *
 * @param stages 按路线顺序排列的阶段与课程。
 * @returns 前置关系未指向更早课程的引用标识集合。
 */
function invalidIds(stages: Stage[]): Set<string> {
    const seen = new Set<string>();
    const invalid = new Set<string>();
    for (const ref of stages.flatMap((stage) => stage.courses)) {
        if (ref.prerequisite_id !== null && !seen.has(ref.prerequisite_id)) invalid.add(ref.course_id);
        seen.add(ref.course_id);
    }
    return invalid;
}

/**
 * 校验课程位置及单条、关联的前置依赖，并给出可原子应用的转换。
 *
 * 校验顺序：目标阶段存在 → 位置是 1 到上限的整数 → 课程能定位 → 调整后课程自身的
 * 前置仍排在更早位置。随后比较调整前后的非法集合，只把新出现的非法引用判为
 * dependents 并拒绝；已经存在问题的引用允许在本次调整中保持，从而能逐条修复旧草稿。
 * 返回转换而不是新内容，让调用方能在最新草稿上原子应用；若期间草稿已被其他编辑
 * 替换，转换会重新校验（见 applyToLatest），失败时保留原草稿。
 *
 * @param content 作为校验起点的路线内容。
 * @param courseId 当前调整的课程标识。
 * @param fields 待应用的目标阶段、顺序和前置课程。
 * @returns 可应用的转换；stage、order、prerequisite 表示字段错误，dependents 附带受影响课程。
 */
export function planArrangement(
    content: RouteContent,
    courseId: string,
    fields: ArrangementFields,
):
    | { transform: ArrangementTransform }
    | { error: 'stage' | 'order' | 'prerequisite' }
    | { error: 'dependents'; ids: string[] } {
    const destination = content.stages.find((stage) => stage.stage_id === fields.stageId);
    if (!destination) return { error: 'stage' };
    const order = parseOrder(fields.order);
    if (order === null || order > arrangementCount(destination, courseId)) return { error: 'order' };
    const stages = placeCourse(content.stages, courseId, fields, order);
    if (!stages) return { error: 'stage' };
    const invalid = invalidIds(stages);
    if (invalid.has(courseId)) return { error: 'prerequisite' };

    // 避免这次调整破坏原本有效的关系，同时允许逐条修复已有问题的草稿。
    const previousInvalid = invalidIds(content.stages);
    const dependents = [...invalid].filter((id) => !previousInvalid.has(id));
    if (dependents.length) return { error: 'dependents', ids: dependents };

    // 阶段引用未变时复用试排，否则在最新草稿上重新校验，以保留期间发生的编辑。
    return {
        transform: (value) =>
            value.stages === content.stages ? { ...value, stages } : applyToLatest(value, courseId, fields),
    };
}

/**
 * 在较新的草稿内容上重新校验并应用编排。
 *
 * 用户确认调整到 React 提交草稿之间，stages 可能已被其他编辑改写，此时不能在旧快照
 * 上直接替换。重新调用 planArrangement，校验通过才应用，失败时原样返回，让外层刷新后
 * 的草稿保持自洽。
 *
 * @param content 已发生其他更新的路线内容。
 * @param courseId 要调整的课程标识。
 * @param fields 原操作使用的目标编排字段。
 * @returns 应用成功后的新内容；校验失败时为传入的 content。
 */
function applyToLatest(content: RouteContent, courseId: string, fields: ArrangementFields): RouteContent {
    const result = planArrangement(content, courseId, fields);
    return 'transform' in result ? result.transform(content) : content;
}
