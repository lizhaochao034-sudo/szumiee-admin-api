/** 学习管理各页面共用的标题与操作区。 */
import type { ReactNode } from 'react';
import styles from './LearningPageHeader.module.css';

/** 按现有路线页布局呈现标题与可选操作。 */
export default function LearningPageHeader({
    title,
    actions,
    eyebrow,
    description,
    className = '',
    actionsClassName = '',
}: {
    title: string;
    actions?: ReactNode;
    eyebrow?: string;
    description?: string;
    className?: string;
    actionsClassName?: string;
}) {
    return (
        <header className={styles.header + ' ' + className}>
            {eyebrow || description ? (
                <div>
                    {eyebrow && <div className={styles.eyebrow}>{eyebrow}</div>}
                    <h1>{title}</h1>
                    {description && <div className={styles.description}>{description}</div>}
                </div>
            ) : (
                <h1>{title}</h1>
            )}
            {actions != null && <div className={styles.actions + ' ' + actionsClassName}>{actions}</div>}
        </header>
    );
}
