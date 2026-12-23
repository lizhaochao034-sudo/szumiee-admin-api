// 学习名单筛选浮层。
import { FilterOutlined } from '@ant-design/icons';
import { Button, Popover, Select } from 'antd';
import { useState } from 'react';
import styles from '../ProgressRoster.module.css';
import { fields, type Field, optionLabel } from './filters';

export function FilterHeader({
    field,
    options,
    selected,
    onApply,
}: {
    field: Field;
    options: string[];
    selected: string[];
    onApply: (values: string[]) => void;
}) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<string[]>([]);
    const apply = () => {
        onApply(draft);
        setOpen(false);
    };
    return (
        <Popover
            placement="top"
            trigger="click"
            open={open}
            onOpenChange={(isOpen) => {
                setOpen(isOpen);
                if (isOpen) {
                    setDraft(selected);
                }
            }}
            content={
                <div
                    style={{ width: 220 }}
                    role="dialog"
                    aria-label={fields[field] + '筛选'}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            setOpen(false);
                            document.getElementById('roster-filter-' + field)?.focus();
                        }
                    }}
                >
                    <Select
                        mode="multiple"
                        placeholder="全部"
                        aria-label={fields[field] + '选项'}
                        showSearch={{ optionFilterProp: 'label' }}
                        value={draft}
                        allowClear
                        onChange={setDraft}
                        style={{ width: 220 }}
                        maxTagCount="responsive"
                        options={options.map((value) => ({ value, label: optionLabel(field, value) }))}
                    />
                    <div className={styles.filterActions}>
                        <Button size="small" onClick={() => setOpen(false)}>
                            取消
                        </Button>
                        <Button type="primary" size="small" onClick={apply} className="admin-primary-gradient">
                            确定
                        </Button>
                    </div>
                </div>
            }
        >
            <button
                id={'roster-filter-' + field}
                className={`${styles.filterTrigger} roster-filter-trigger`}
                data-active={selected.length > 0}
                type="button"
                aria-label={fields[field] + '筛选'}
                aria-expanded={open}
            >
                <span>{fields[field]}</span> <FilterOutlined />
            </button>
        </Popover>
    );
}
