// 按工作表与目标教室预览并确认导入座位图。
import { useEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import { jsonBody, requestSeat } from './seatingApi';
import type { Preview, Room } from './seatingApi';
import { SeatGrid } from './SeatGrid';

// @param props 教室列表、默认教室及导入结果回调。
// @returns 读表、核对布局并确认生成的独立弹窗。
export function SeatImportDialog({
    rooms,
    current,
    close,
    imported,
}: {
    rooms: Room[];
    current?: Room;
    close: () => void;
    // 回执不确定时不切换教室，由页面回读核对。
    imported: (id: string | null) => void;
}) {
    const [file, setFile] = useState<File | null>(null);
    const [sheets, setSheets] = useState<string[]>([]);
    const [sheet, setSheet] = useState('');
    const [target, setTarget] = useState(current?.has_layout ? '' : (current?.classroom_id ?? ''));
    const [name, setName] = useState('');
    const [checked, setChecked] = useState<{ file: File; key: string; data: Preview } | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const room = rooms.find((item) => item.classroom_id === target);
    const roomName = room?.name ?? name.trim();
    const blocked = room?.has_layout
        ? '该教室已有布局，请使用布局编辑。'
        : !target && rooms.some((item) => item.name === roomName)
          ? '已有同名教室，请选择该教室或修改名称。'
          : '';
    const key = JSON.stringify([sheet, target, roomName]);
    const preview = checked?.file === file && checked?.key === key ? checked?.data : undefined;

    useEffect(() => {
        if (!file) return;
        const controller = new AbortController();
        const form = new FormData();

        form.append('file', file);
        requestSeat('/layout-imports/sheets', { method: 'POST', body: form, signal: controller.signal })
            .then((response) => response.json())
            .then((result: { sheets: string[] }) => {
                if (controller.signal.aborted) return;
                setSheets(result.sheets);
                setSheet(result.sheets[0] ?? '');
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setError(String(reason));
            });
        return () => controller.abort();
    }, [file]);

    useEffect(() => {
        if (!file || !sheet || !roomName || blocked) return;
        const controller = new AbortController();
        const form = new FormData();

        form.append('file', file);
        form.append('sheet_name', sheet);
        if (target) form.append('target_classroom_id', target);
        else form.append('new_classroom_name', roomName);

        requestSeat('/layout-imports/preview', { method: 'POST', body: form, signal: controller.signal })
            .then((response) => response.json())
            .then((data: Preview) => {
                if (!controller.signal.aborted) setChecked({ file, key, data });
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setError(String(reason));
            });
        return () => controller.abort();
    }, [file, sheet, roomName, target, blocked, key]);

    function resetPreview() {
        setChecked(null);
        setError('');
    }

    async function confirm() {
        if (!preview?.preview_id) return;
        setBusy(true);
        try {
            const response = await requestSeat(
                '/layout-imports/confirm',
                jsonBody('POST', {
                    preview_id: preview.preview_id,
                }),
            );

            const receipt = await response.json();
            const id = receipt?.['classroom_id'];
            const count = receipt?.['seat_count'];
            const isConfirmed =
                response.status === 201 &&
                typeof id === 'string' &&
                Boolean(id.trim()) &&
                (!target || target === id) &&
                Number.isInteger(count) &&
                count === preview['seat_count'];

            imported(isConfirmed ? id : null);
        } catch (reason) {
            // 仅契约明确拒绝的请求允许重新预览；其余情况可能已经写入。
            const status = reason instanceof Error && 'status' in reason ? reason.status : undefined;
            if (typeof status !== 'number' || ![401, 403, 404, 409, 422].includes(status)) {
                imported(null);
                return;
            }
            resetPreview();
            setError(String(reason) + '。请重新选择文件并核对预览。');
        } finally {
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            centered
            width={860}
            className="seat-import-modal"
            title="导入 Excel 座位图"
            mask={{ closable: false }}
            onCancel={busy ? undefined : close}
            keyboard={!busy}
            closable={!busy}
            footer={
                <div className="seat-module seat-actions">
                    <button disabled={busy} onClick={close}>
                        取消
                    </button>
                    <button
                        className="seat-primary"
                        disabled={busy || Boolean(blocked) || !preview?.preview_id}
                        onClick={() => void confirm()}
                    >
                        确认生成
                    </button>
                </div>
            }
        >
            <div className="seat-module">
                <p>座位格填「座」，通道留空。支持讲台、前门、后门、门、窗。姓名和编号由系统管理。</p>
                <fieldset className="seat-fields seat-import-fields" disabled={busy}>
                    <div className="seat-file-field">
                        <span>Excel 文件</span>
                        <div className="seat-file-control">
                            <input
                                ref={fileInput}
                                className="seat-file-input"
                                id="seat-layout-file"
                                type="file"
                                accept=".xlsx"
                                aria-label="选择 Excel 座位表文件"
                                onChange={(event) => {
                                    resetPreview();
                                    setFile(event.target.files?.[0] ?? null);
                                    setSheets([]);
                                    setSheet('');
                                }}
                            />
                            <button
                                type="button"
                                className="seat-file-button"
                                disabled={busy}
                                onClick={() => fileInput.current?.click()}
                            >
                                选择 Excel 文件
                            </button>
                            {file ? (
                                <span className="seat-file-name" title={file.name}>
                                    {file.name}
                                    <small>{(file.size / 1024).toFixed(0)} KB</small>
                                </span>
                            ) : (
                                <span className="seat-file-placeholder">尚未选择文件，仅支持 .xlsx</span>
                            )}
                            {file && (
                                <button
                                    type="button"
                                    className="seat-file-clear"
                                    disabled={busy}
                                    onClick={() => {
                                        resetPreview();
                                        setFile(null);
                                        setSheets([]);
                                        setSheet('');
                                        if (fileInput.current) fileInput.current.value = '';
                                    }}
                                >
                                    清除
                                </button>
                            )}
                        </div>
                    </div>
                    <label>
                        工作表
                        <select
                            aria-label="工作表"
                            value={sheet}
                            disabled={!sheets.length}
                            onChange={(event) => {
                                resetPreview();
                                setSheet(event.target.value);
                            }}
                        >
                            {!sheets.length && <option value="">请选择文件</option>}
                            {sheets.map((option) => (
                                <option key={option}>{option}</option>
                            ))}
                        </select>
                    </label>
                    <label>
                        目标教室
                        <select
                            aria-label="目标教室"
                            value={target}
                            onChange={(event) => {
                                resetPreview();
                                setTarget(event.target.value);
                            }}
                        >
                            <option value="">新建教室</option>
                            {rooms.map((item) => (
                                <option key={item.classroom_id} value={item.classroom_id}>
                                    {item.name}
                                    {item.has_layout && ' · 已有布局'}
                                </option>
                            ))}
                        </select>
                    </label>
                    {!target && (
                        <label>
                            新教室名称
                            <input
                                value={name}
                                maxLength={40}
                                onChange={(event) => {
                                    const nextName = event.target.value;

                                    if (nextName.trim() !== roomName) resetPreview();
                                    setName(nextName);
                                }}
                            />
                        </label>
                    )}
                </fieldset>
                <section className="seat-plan" aria-label="识别预览">
                    {blocked || error ? (
                        <p role="alert">{blocked || error}</p>
                    ) : !file ? (
                        <p>请选择 .xlsx 文件。</p>
                    ) : !sheet ? (
                        <p>正在读取工作表…</p>
                    ) : !roomName ? (
                        <p>请输入新教室名称。</p>
                    ) : !preview ? (
                        <p>正在识别工作表…</p>
                    ) : (
                        <>
                            <p>
                                {roomName} · {preview.seat_count} 个座位，从 01 编号
                            </p>
                            {preview.errors.length > 0 && (
                                <ul role="alert">
                                    {preview.errors.map((issue, index) => (
                                        <li key={index}>
                                            {issue.cell} {issue.message}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <SeatGrid tiles={preview.cells} />
                        </>
                    )}
                </section>
            </div>
        </Modal>
    );
}
