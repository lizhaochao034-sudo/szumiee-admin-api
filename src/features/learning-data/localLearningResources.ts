/**
 * @fileoverview 在管理员、课程及章节范围内保存浏览器资料，同步同页和跨标签页变更。
 *
 * 资料说明、自定义链接和章节选用的课程链接只写入 localStorage，不提交给
 * /api/auth/learning 接口；共享库提供的 materials 与章节 references 仍由接口读取。
 * 存储键由管理员 ID、课程 ID 和可选章节 ID 组成，不同管理员的资料互不可见。
 */

import { useCallback, useSyncExternalStore } from 'react';
import { safeResourceUrl } from '../course-library/courseEditorModel';

/** 管理员自行添加的资料链接，url 已规范化为不含凭据的地址。 */
export type ResourceLink = { name: string; url: string };
/** 单个作用域保存的资料：说明、自定义链接和章节选用的课程链接。 */
type LocalResources = { note: string; links: ResourceLink[]; selectedUrls: string[] };

/**
 * 资料记录的初始值，记录不存在时直接复用该对象。
 *
 * 返回的是同一份对象，调用方需视为只读，修改前应先复制字段。
 */
export const emptyResources: LocalResources = { note: '', links: [], selectedUrls: [] };
/** 同页更新使用的自定义事件名，detail 携带发生变化的存储键。 */
const changeEvent = 'szumiee:local-learning-resources';
/** 存储不可用时的标记值，与 null（记录不存在）和损坏的字符串区分开。 */
const unavailable = Symbol('local storage unavailable');

/**
 * 规范化 HTTP(S) 链接，供去重和存储使用。
 *
 * 先用 safeResourceUrl 限定协议，再拒绝包含用户名或密码的地址，
 * 因此保存的链接不会把凭据写进浏览器存储或展示在列表里。
 *
 * @param value 待检查的资料地址。
 * @returns 不含用户名或密码的规范地址，无效时返回 undefined。
 */
export function normalizeResourceUrl(value?: string) {
    const href = safeResourceUrl(value);
    if (!href) return undefined;
    const url = new URL(href);
    return url.username || url.password ? undefined : url.href;
}

/**
 * 读取浏览器中的原始资料记录，并区分记录不存在和存储不可用。
 *
 * 隐私模式或权限受限时 getItem 会抛错，此时返回标记值而不是 undefined，
 * 让调用方区分“没有记录”和“读不到记录”。
 *
 * @param key 管理员、课程及可选章节对应的存储键。
 * @returns 原始字符串、空值或不可用标记。
 */
function readRaw(key: string) {
    try {
        return localStorage.getItem(key);
    } catch {
        return unavailable;
    }
}

/**
 * 解析并检查资料说明、链接和已选项，避免对损坏记录写入。
 *
 * 每条链接的 url 必须与规范化结果完全一致，手工篡改或删除链接都会被判为损坏；
 * 判定失败返回 undefined，界面据此禁用编辑，防止用空数据覆盖原值。
 *
 * @param raw 浏览器读取结果。
 * @returns 可用资料状态，读取异常或数据损坏时返回 undefined。
 */
function parseResources(raw: ReturnType<typeof readRaw>): LocalResources | undefined {
    if (raw === null) return emptyResources;
    if (raw === unavailable) return undefined;
    try {
        const data = JSON.parse(raw) as Partial<LocalResources> | null;
        if (
            typeof data?.note === 'string' &&
            Array.isArray(data.links) &&
            Array.isArray(data.selectedUrls) &&
            data.links.every(
                (link) =>
                    typeof link?.name === 'string' &&
                    typeof link.url === 'string' &&
                    normalizeResourceUrl(link.url) === link.url,
            ) &&
            data.selectedUrls.every((url) => typeof url === 'string')
        ) {
            return { note: data.note, links: data.links, selectedUrls: data.selectedUrls };
        }
    } catch {
        // 无法解析时保留原值，避免覆盖异常数据。
    }
    return undefined;
}

/**
 * 订阅指定范围的浏览器资料，并提供基于最新状态的更新入口。
 *
 * 订阅的是原始字符串而不是解析结果，避免每次渲染都生成新对象；
 * 更新时重新读取当前记录再合并，保留弹窗打开后对同一记录的其他改动。
 *
 * @param adminId 用于隔离资料的管理员 ID。
 * @param courseId 所属课程 ID。
 * @param chapterId 所属章节 ID，省略时使用课程级资料。
 * @returns 当前资料和更新函数，资料损坏或不可读时 data 为 undefined。
 */
export function useLocalLearningResources(adminId: string, courseId: string, chapterId?: string) {
    const key = 'szumiee.learning.resources.v1:' + JSON.stringify([adminId, courseId, chapterId ?? null]);
    const subscribe = useCallback(
        (notify: () => void) => {
            /** 通知存储变更，key 为 null 表示存储被整体清空。 */
            function onStorage(event: StorageEvent) {
                if (event.key === key || event.key === null) notify();
            }
            /**
             * 仅响应当前存储键在同一页面内的更新。
             * @param event 页面派发的资料更新事件。
             */
            function onLocalChange(event: Event) {
                if (event instanceof CustomEvent && event.detail === key) notify();
            }
            window.addEventListener('storage', onStorage);
            window.addEventListener(changeEvent, onLocalChange);
            return () => {
                window.removeEventListener('storage', onStorage);
                window.removeEventListener(changeEvent, onLocalChange);
            };
        },
        [key],
    );
    const getSnapshot = useCallback(() => readRaw(key), [key]);
    // 订阅原始字符串，保证存储值未变化时 React 读取到同一快照。
    const raw = useSyncExternalStore(subscribe, getSnapshot);

    /**
     * 读取最新值后写回变更并通知同页订阅者。
     *
     * 写入前重新解析当前记录，损坏或不可读时直接拒绝，避免覆盖已有的正常数据。
     *
     * @param transform 基于最新状态生成新资料的函数。
     * @throws 无法读取或保存时抛出提示。
     */
    function update(transform: (data: LocalResources) => LocalResources) {
        // 保存时重新读取，保留打开弹窗后已经保存的其他字段。
        const current = parseResources(readRaw(key));
        if (!current) throw new Error('无法读取浏览器中的学习资料，原有内容未被覆盖。');
        const next = transform(current);
        try {
            localStorage.setItem(key, JSON.stringify(next));
        } catch {
            throw new Error('未能保存，请检查浏览器存储权限或剩余空间。');
        }
        window.dispatchEvent(new CustomEvent(changeEvent, { detail: key }));
    }

    return { data: parseResources(raw), update };
}
