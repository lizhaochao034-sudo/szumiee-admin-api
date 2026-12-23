// 统一展示列表页码和翻页操作。
import styles from './Pagination.module.css';

type PaginationProps = {
    page: number;
    onChange: (page: number) => void;
    totalPages?: number;
    hasNext?: boolean;
    disabled?: boolean;
    label?: string;
};

function getPageNumbers(page: number, last: number) {
    const start = Math.max(1, Math.min(page - 2, last - 4));
    const end = Math.min(last, start + 4);
    const pages = Array.from({ length: end - start + 1 }, (_, index) => start + index);

    if (start > 1) pages.unshift(1);
    if (end < last) pages.push(last);
    return pages;
}

// @param props 页码、切换回调及已知的分页范围。
// @returns 右对齐的导航。总页数未知时，范围截至当前可访问的下一页。
export function Pagination({ page, onChange, totalPages, hasNext, disabled, label = '列表分页' }: PaginationProps) {
    const last = Math.max(page, totalPages ?? page + Number(Boolean(hasNext)));
    const pages = getPageNumbers(page, last);

    return (
        <nav className={styles['pagination']} aria-label={label}>
            <button
                type="button"
                aria-label="上一页"
                disabled={disabled || page === 1}
                onClick={() => onChange(page - 1)}
            >
                <span aria-hidden="true">‹</span>
            </button>
            {pages.map((number, index) => (
                <span className={styles['item']} key={number}>
                    {index > 0 && number - pages[index - 1] > 1 && (
                        <span className={styles['gap']} aria-hidden="true">
                            …
                        </span>
                    )}
                    <button
                        type="button"
                        aria-label={'第 ' + number + ' 页'}
                        aria-current={number === page ? 'page' : undefined}
                        disabled={disabled}
                        onClick={() => {
                            if (number !== page) onChange(number);
                        }}
                    >
                        {number}
                    </button>
                </span>
            ))}
            <button
                type="button"
                aria-label="下一页"
                disabled={disabled || page >= last}
                onClick={() => onChange(page + 1)}
            >
                <span aria-hidden="true">›</span>
            </button>
        </nav>
    );
}
