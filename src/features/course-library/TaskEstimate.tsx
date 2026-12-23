// 允许清空预计用时，或按预设及自定义整数填写。
import { Button, InputNumber, Space } from 'antd';

const presets = [10, 15, 30, 45, 60, 90, 120];

export default function TaskEstimate({
    id,
    value,
    onChange,
}: {
    id?: string;
    value: number | null;
    onChange: (value: number | null) => void;
}) {
    return (
        <Space vertical size={4}>
            <InputNumber
                id={id}
                aria-label="预计用时（分钟）"
                value={value}
                placeholder="选填"
                changeOnBlur={false}
                onChange={onChange}
            />
            <Space wrap size={4}>
                {presets.map((minutes) => (
                    <Button
                        key={minutes}
                        size="small"
                        onClick={() => onChange(minutes)}
                        type={value === minutes ? 'primary' : 'default'}
                    >
                        {minutes} 分钟
                    </Button>
                ))}
                <Button size="small" onClick={() => onChange(null)}>
                    不设置
                </Button>
            </Space>
        </Space>
    );
}
