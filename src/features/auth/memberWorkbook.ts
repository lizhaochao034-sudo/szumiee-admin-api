import { readWorkbookRows } from '../course-library/courseWorkbook';

export const MEMBER_HEADERS = ['姓名', '院校', '专业', '年级', '学号', '登录名（选填）'];

export async function readMemberWorkbook(file: File): Promise<string[][]> {
    if (!/\.xlsx$/i.test(file.name) || file.size > 1024 * 1024) {
        throw new Error('请选择不超过 1 MiB 的 .xlsx 文件');
    }
    const rows = await readWorkbookRows(file, MEMBER_HEADERS);
    if (!rows.length || rows.length > 100) throw new Error('每份名单须包含 1 至 100 行成员数据');
    return rows.map(({ fields }) => fields);
}
