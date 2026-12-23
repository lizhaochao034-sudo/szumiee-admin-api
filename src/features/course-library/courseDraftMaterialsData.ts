// 校验课程外链并合并待保存的资料。

import type { SharedCourseDetail } from '../learning-data/sharedCourseRepository';

export type Material = SharedCourseDetail['materials'][number];
export const linkNames = ['网课链接', '网盘链接'] as const;
export type CourseLinkEdits = Partial<Record<(typeof linkNames)[number], string>>;

export function readLink(raw: string | null) {
    const value = raw?.trim() ?? '';

    if (value.length > 2048 || !/^https?:\/\/[^/\\?#]/i.test(value) || /[\s\\]/.test(value)) return undefined;
    if (value.split('/')[2]?.split(/[?#]/)[0].includes('@')) return undefined;
    try {
        return new URL(value).href;
    } catch {
        return undefined;
    }
}

export function findLinks(materials: Material[], name: string) {
    return materials.filter((item) => item['name'] === name && item['oss_key'] === null && item['url'] !== null);
}

// 生成完整资料数组，只更新唯一匹配的外链，保留对象键和原有顺序。
// @param materials 服务端回读的正式资料数组。
// @param edits 用户修改过的字段。空值表示移除对应外链。
// @returns 待提交资料、字段错误和变更标记。
export function prepareCourseMaterials(materials: Material[], edits: CourseLinkEdits) {
    let items = materials;
    const errors: CourseLinkEdits = {};

    for (const name of linkNames) {
        const value = edits[name]?.trim();
        const matches = findLinks(materials, name);
        const original = matches[0];

        if (value === undefined || matches.length > 1 || value === (original?.['url'] ?? '')) continue;
        if (value && !readLink(value)) {
            errors[name] = '请输入不含用户名和密码的完整 HTTP 或 HTTPS 链接。';
            continue;
        }

        const next = { name, oss_key: null, url: value };

        if (original) {
            items = value
                ? items.map((item) => (item === original ? next : item))
                : items.filter((item) => item !== original);
        } else if (value) {
            items = [...items, next];
        }
    }

    return { items, errors, changed: items !== materials || Object.keys(errors).length > 0 };
}
