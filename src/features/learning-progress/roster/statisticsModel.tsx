// 课程统计字段与比率格式。

export const countLabels = ['应学', '在学', '已学完'];

export const stages = ['初阶', '中阶'] as const;

export const ratioText = (ratio: number | null) => (ratio === null ? '—' : ratio + '%');
