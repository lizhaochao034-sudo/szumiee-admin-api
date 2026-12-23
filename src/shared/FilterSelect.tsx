import { Select } from 'antd';
export default function FilterSelect({
    label,
    value,
    options,
    change,
    disabled = false,
    loading = false,
}: {
    label: string;
    value?: string;
    options: { value: string; label: string }[];
    change: (v: string) => void;
    disabled?: boolean;
    loading?: boolean;
}) {
    return (
        <Select
            aria-label={label + '筛选'}
            placeholder="全部"
            allowClear
            style={{ width: 220 }}
            disabled={disabled}
            loading={loading}
            notFoundContent={loading ? '加载中…' : '暂无匹配项'}
            showSearch={{ optionFilterProp: 'label' }}
            value={value || undefined}
            options={options}
            onChange={(v) => change(v ?? '')}
        />
    );
}
