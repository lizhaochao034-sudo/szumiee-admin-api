// 认定申请筛选控件。
import SearchChoice from '../../../shared/FilterSelect';
import { FilterOutlined } from '@ant-design/icons';
import { Button, Popover } from 'antd';

export function Filter({ name, active, children }: { name: string; active?: boolean; children: React.ReactNode }) {
    return (
        <Popover trigger="click" placement="top" content={children}>
            <Button
                type="text"
                size="small"
                className="cert-filter-trigger"
                icon={<FilterOutlined />}
                aria-label={name + '筛选'}
                aria-pressed={!!active}
            />
        </Popover>
    );
}

export function FilterSelect({
    name,
    value,
    options,
    change,
}: {
    name: string;
    value: string;
    options: Record<string, string>;
    change: (v: string) => void;
}) {
    return (
        <div>
            <div>{name}</div>
            <SearchChoice
                label={name}
                value={value}
                change={change}
                options={Object.entries(options).map(([value, label]) => ({ value, label }))}
            />
        </div>
    );
}
