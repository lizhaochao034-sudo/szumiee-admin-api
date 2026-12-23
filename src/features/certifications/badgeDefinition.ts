// 对照 #54 上传结果和 #35、#36 定义回执，避免重试改写已有图标版本。
import { uploadLibraryFile } from '../engagement/libraryFiles';
import { request } from './data';

export type Badge = {
    badge_id: string;
    name: string;
    intro: string;
    image_url: string;
    icon_file_id?: string | null;
    icon_content_version?: number | null;
    type: string;
    status: string;
    version: number;
};

type Icon = { fileId: string; version?: number } | { url: string };
type SaveResult = { saved: Badge } | { message: string };

// @returns 仅确认与本次选图一致的新建资料。无法确认时须先核对资料库并重新选图。
export async function uploadBadgeIcon(file: File) {
    const result = await uploadLibraryFile(file, {
        purpose: 'general',
        title: file.name.trim(),
        description: '',
        folder_id: null,
    });

    if (result.state !== 'confirmed' || result.file['media_type'] !== file.type) return;
    return { fileId: result.file['file_id'], version: result.file['content_version'] };
}

function matchesIcon(saved: Badge, original?: Badge, icon?: Icon) {
    if (!icon) {
        return (
            !!original &&
            saved['image_url'] === original['image_url'] &&
            (saved['icon_file_id'] ?? null) === (original['icon_file_id'] ?? null) &&
            (saved['icon_content_version'] ?? null) === (original['icon_content_version'] ?? null)
        );
    }

    if ('url' in icon) {
        return (
            saved['icon_file_id'] == null &&
            saved['icon_content_version'] == null &&
            new URL(saved['image_url']).href === new URL(icon.url).href
        );
    }

    const version = saved['icon_content_version'];

    return (
        saved['icon_file_id'] === icon.fileId &&
        saved['image_url'] === '/api/auth/badges/' + saved['badge_id'] + '/icon' &&
        typeof version === 'number' &&
        Number.isSafeInteger(version) &&
        version > 0 &&
        (icon.version === undefined || version === icon.version)
    );
}

// @param original 编辑前的列表项，新增时省略。编辑时仅发送有变化的图标来源。
// @returns 写入已确认的定义，或需要关闭表单后回读的原因。
// @throws 字段明确被拒绝时允许在原表单手动修正。
export async function saveBadgeDefinition(draft: Badge, original: Badge | undefined, icon: Icon): Promise<SaveResult> {
    const isFile = 'fileId' in icon;
    const hasChange = isFile
        ? icon.version !== undefined || icon.fileId !== original?.['icon_file_id']
        : !!original?.['icon_file_id'] || icon.url !== original?.['image_url'];
    const source = isFile ? { icon_file_id: icon.fileId } : { image_url: icon.url };
    const name = draft['name'] !== original?.['name'] ? draft['name'].trim() : undefined;
    const intro = draft['intro'] !== original?.['intro'] ? draft['intro'].trim() : undefined;
    const body = {
        name,
        intro,
        type: draft['type'],
        ...(hasChange ? source : {}),
        ...(original && { status: draft['status'], expected_version: original['version'] }),
    };

    try {
        const response = original
            ? await request('badges/' + encodeURIComponent(original['badge_id']), body, 'PATCH')
            : await request('badges', body);
        const saved: Badge = await response.json();

        if (
            response.status === (original ? 200 : 201) &&
            typeof saved?.['badge_id'] === 'string' &&
            saved['badge_id'].trim() &&
            (!original || saved['badge_id'] === original['badge_id']) &&
            saved['version'] === (original?.['version'] ?? 0) + 1 &&
            saved['name'] === (name ?? original?.['name']) &&
            saved['intro'] === (intro ?? original?.['intro']) &&
            saved['type'] === draft['type'] &&
            saved['status'] === (original ? draft['status'] : 'active') &&
            matchesIcon(saved, original, hasChange ? icon : undefined)
        ) {
            return { saved };
        }
    } catch (error) {
        if (error instanceof Error && 'status' in error) {
            if (error.status === 422) throw error;
            if ([401, 403, 404, 409].includes(Number(error.status))) {
                return { message: error.message + '，请关闭后重新读取徽章。' };
            }
        }
    }

    return { message: '徽章保存结果待核对，请关闭后重新读取徽章，避免重复提交。' };
}
