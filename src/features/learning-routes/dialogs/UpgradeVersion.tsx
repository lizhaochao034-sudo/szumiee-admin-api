// 选择可用的课程升级版本。
import { Button, Select } from 'antd';
import { useState } from 'react';
import type { CourseVersion } from '../../learning-data/types';
import { Text } from '../arrangement/RouteText';
import { versionOption } from '../arrangement/arrangementModel';

/**
 * 提供将本地课程引用升级到较新版本的操作。
 * 用户选中并采用后才更新草稿。
 *
 * @param props 已保存版本、当前引用版本和采用回调。
 * @returns 版本升级控件，无较新版本时为 null。
 */
export function UpgradeVersion({
    versions,
    current,
    adopt,
    disabled,
}: {
    versions: CourseVersion[];
    current: number;
    adopt: (version: number) => void;
    disabled?: boolean;
}) {
    const [version, setVersion] = useState<number>();
    const newer = versions.filter((item) => item.version > current).sort((left, right) => right.version - left.version);
    if (!newer.length) return null;
    return (
        <div className="lr-select-field">
            <Text>升级引用版本</Text>
            <div className="lr-upgrade">
                <Select
                    aria-label="选择升级版本"
                    placeholder="选择较新版本"
                    disabled={disabled}
                    value={version}
                    options={newer.map(versionOption)}
                    onChange={setVersion}
                />
                <Button
                    disabled={disabled || !newer.some((item) => item.version === version)}
                    onClick={() => {
                        if (version !== undefined) adopt(version);
                    }}
                >
                    采用版本
                </Button>
            </div>
        </div>
    );
}
