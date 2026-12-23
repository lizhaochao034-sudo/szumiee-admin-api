// 声明工作簿读取器返回的原始课程章节行。

export type WorkbookChapter = {
    rowNumber: number;
    stage: string;
    course: string;
    chapterNo: string;
    chapterName: string;
    tasks: string[];
};

// @param file 由管理员选择的 Excel 工作簿。
// @returns 唯一可见数据表中的课程章节行。
export function readCourseWorkbook(file: File): Promise<WorkbookChapter[]>;
export function readWorkbookRows(file: File, headers?: string[]): Promise<{ rowNumber: number; fields: string[] }[]>;
