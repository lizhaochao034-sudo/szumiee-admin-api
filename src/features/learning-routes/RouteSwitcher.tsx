import { Select } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { useLayoutEffect, useRef, useState } from 'react';

type RouteOption = { value: string; label: string };
type Props = {
    items: RouteOption[];
    active: string | undefined;
    draft: string;
    disabled: boolean;
    onSelect: (id: string) => void;
};

const menuWidth = 138;
const gap = 4;

/** 根据实际标签宽度收纳路线，给当前路线和新建草稿保留位置。 */
export function RouteSwitcher({ items, active, draft, disabled, onSelect }: Props) {
    const host = useRef<HTMLDivElement>(null);
    const measure = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [count, setCount] = useState(items.length);
    const selected = items.find((item) => item.value === active);
    const unsaved = active && !selected;
    const tabs = unsaved ? [...items, { value: active, label: draft }] : items;
    const activeIndex = tabs.findIndex((item) => item.value === active);
    useLayoutEffect(() => {
        const box = host.current,
            probe = measure.current;
        if (!box || !probe) return;
        function fit() {
            if (!box || !probe) return;
            const widths = Array.from(probe.children, (el) => el.getBoundingClientRect().width);
            const available = box.clientWidth;
            if (widths.reduce((sum, w) => sum + w + gap, -gap) <= available) {
                setCount(widths.length);
                return;
            }
            let space = available - menuWidth - gap - (widths[activeIndex] ?? 0);
            let shown = activeIndex >= 0 ? 1 : 0;
            for (const [i, width] of widths.entries()) {
                if (i === activeIndex) continue;
                if (space < width + gap) break;
                space -= width + gap;
                shown++;
            }
            setCount(shown);
        }
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(box);
        observer.observe(probe);
        return () => observer.disconnect();
    }, [items, activeIndex, draft]);
    const overflow = count < tabs.length && items.length > 0;
    const visible = tabs.filter(
        (item, i) => !overflow || item.value === active || i < count - (activeIndex >= count ? 1 : 0),
    );
    return (
        <div className="lr-quick" ref={host}>
            <div className="lr-route-tabs">
                {visible.map((item) =>
                    unsaved && item.value === active ? (
                        <span key={item.value} title={item.label} className="lr-new-route-tab">
                            {item.label}
                        </span>
                    ) : (
                        <button
                            key={item.value}
                            type="button"
                            aria-pressed={item.value === active}
                            title={item.label}
                            disabled={disabled}
                            onClick={() => onSelect(item.value)}
                        >
                            {item.label}
                        </button>
                    ),
                )}
            </div>
            {overflow && (
                <Select
                    aria-label="全部路线"
                    style={{ width: menuWidth, flexShrink: 0 }}
                    popupMatchSelectWidth={320}
                    listHeight={352}
                    disabled={disabled}
                    showSearch={{ optionFilterProp: 'label' }}
                    value={selected?.value}
                    onOpenChange={setOpen}
                    labelRender={() => (open ? '搜索路线名称' : '全部路线 ' + items.length)}
                    placeholder={open ? '搜索路线名称' : '全部路线 ' + items.length}
                    options={items}
                    notFoundContent="无匹配路线"
                    onChange={onSelect}
                    menuItemSelectedIcon={<CheckOutlined style={{ color: '#68498f' }} />}
                    optionRender={(option) => <span title={option.data.label}>{option.data.label}</span>}
                />
            )}
            <div aria-hidden="true" className="lr-route-tabs lr-measure" ref={measure}>
                {tabs.map((item) => (
                    <span className="lr-new-route-tab" key={item.value}>
                        {item.label}
                    </span>
                ))}
            </div>
        </div>
    );
}
