// 浏览资料目录、搜索可见文件并执行带版本的维护。
import { ColumnFilter, FilterChips } from '../../shared/RosterControls';
import { FolderOutlined, AppstoreOutlined } from '@ant-design/icons';
import { SearchOutlined } from '@ant-design/icons';
import { Modal, Input, Button } from 'antd';
import { Fragment } from 'react';
import { FilePanel } from './FilePanel';
import { MAX_UPLOAD_BYTES, refreshLibraryFile } from './libraryFiles';
import { UploadCoursePicker } from './UploadCoursePicker';
import { RouteArchiveDialog } from './RouteArchiveDialog';
import './engagement.css';
import './library-page.css';
import { folderCounts, readFolderPath, formatLocation } from './library/folders';
import { useLibrary } from './library/useLibrary';

// @returns 提供根目录、路径导航、文件列表与详情操作的资料管理页面。
export function LibraryPage() {
    const {
        hasBusinessAccess,
        canManageFolders,
        canUpload,
        readDetails,
        archiveOpen,
        setArchiveOpen,
        trail,
        term,
        setTerm,
        locatedId,
        setLocatedId,
        detailLocation,
        setDetailLocation,
        sentinel,
        locatedButton,
        cancelFocus,
        setFileRevision,
        detail,
        setDetail,
        edit,
        setEdit,
        name,
        setName,
        target,
        setTarget,
        upload,
        setUpload,
        setUploadUncertain,
        fileTitle,
        setFileTitle,
        description,
        setDescription,
        uploadRoot,
        setUploadRoot,
        uploadPath,
        setUploadPath,
        purpose,
        setPurpose,
        uploadCourse,
        setUploadCourse,
        pendingBinding,
        setPendingBinding,
        bindingError,
        message,
        setMessage,
        busy,
        form,
        setForm,
        sizeOrder,
        setSizeOrder,
        updateDate,
        setUpdateDate,
        folder,
        roots,
        activeFolder,
        uploadDestination,
        uploadFolders,
        query,
        dirs,
        files,
        targetFound,
        navigateTo,
        perform,
        refresh,
        allowFolderChange,
        saveFolder,
        resetUploadDraft,
        applyBinding,
        uploadFile,
        isUploadDisabled,
        pageFiles,
        visibleFiles,
        openFile,
        changeSearch,
    } = useLibrary();
    return (
        <main className="eng-page library-page">
            <header>
                <div>
                    <small>KNOWLEDGE LIBRARY</small>
                    <h1>资料管理</h1>
                </div>
                {hasBusinessAccess && (
                    <button type="button" onClick={() => setArchiveOpen(true)}>
                        路线归档资料
                    </button>
                )}
            </header>
            {hasBusinessAccess && archiveOpen && <RouteArchiveDialog onClose={() => setArchiveOpen(false)} />}
            <fieldset disabled={busy}>
                <nav className="library-tabs" aria-label="资料目录">
                    <button className="library-root" aria-label="母菜单" title="母菜单" onClick={() => navigateTo([])}>
                        <AppstoreOutlined />
                    </button>
                    {(roots?.page?.items ?? []).map((item) => (
                        <button
                            key={item['folder_id']}
                            aria-label={'进入母菜单 ' + item['name']}
                            aria-pressed={trail[0]?.['folder_id'] === item['folder_id']}
                            onClick={() => navigateTo([item])}
                        >
                            {item['name']}
                            <span className="library-tab-count" title="目录及子目录文件数">
                                {item['subtree_file_count'] ?? '—'}
                            </span>
                        </button>
                    ))}
                    {hasBusinessAccess && (
                        <button
                            aria-label="新建根目录"
                            aria-disabled={!canManageFolders || undefined}
                            onClick={() => {
                                if (!allowFolderChange()) return;
                                navigateTo([]);
                                setForm('folder');
                            }}
                        >
                            ＋
                        </button>
                    )}
                </nav>
                {roots?.error && <p role="alert">母菜单读取失败：{roots.error}</p>}
                <div className="library-body">
                    <div className="library-toolbar roster-panel">
                        <div className="roster-toolbar">
                            <Input
                                allowClear
                                prefix={<SearchOutlined />}
                                aria-label="跨目录搜索文件"
                                placeholder="搜索所有目录的文件，选择结果定位"
                                value={term}
                                onChange={(event) => changeSearch(event.target.value)}
                            />
                            <div>
                                <h2>{folder?.['name'] ?? '资料云盘'}</h2>
                                <small>
                                    {query
                                        ? '跨目录搜索 · 已找到 ' + pageFiles.length + ' 份文件'
                                        : folder
                                          ? '当前目录 ' + folderCounts(activeFolder)
                                          : '母菜单 ' + (roots?.page?.items.length ?? '—') + ' 个'}
                                </small>
                            </div>
                            <Button
                                disabled={!term && !updateDate && !sizeOrder}
                                onClick={() => {
                                    changeSearch('');
                                    setUpdateDate('');
                                    setSizeOrder(undefined);
                                }}
                            >
                                清空筛选
                            </Button>
                        </div>
                        <FilterChips
                            items={[
                                [
                                    '搜索',
                                    term,
                                    () => {
                                        setTerm('');
                                        setDetail(undefined);
                                        setLocatedId(undefined);
                                        cancelFocus();
                                    },
                                ],
                                ['更新日期', updateDate, () => setUpdateDate('')],
                                [
                                    '大小',
                                    sizeOrder ? (sizeOrder === 'asc' ? '升序' : '降序') : '',
                                    () => setSizeOrder(undefined),
                                ],
                            ]}
                        />
                    </div>
                    <div className="library-location">
                        <button
                            data-admin-back=""
                            disabled={!trail.length}
                            onClick={() => navigateTo(trail.slice(0, -1))}
                        >
                            返回上一级
                        </button>
                        <nav aria-label="当前路径" className="library-path">
                            {!trail.length ? (
                                <span aria-current="location">资料云盘</span>
                            ) : (
                                <button onClick={() => navigateTo([])}>资料云盘</button>
                            )}
                            {trail.map((item, index) => (
                                <Fragment key={item['folder_id']}>
                                    <span className="library-path-separator" aria-hidden="true">
                                        ›
                                    </span>
                                    {index === trail.length - 1 ? (
                                        <span aria-current="location">{item['name']}</span>
                                    ) : (
                                        <button onClick={() => navigateTo(trail.slice(0, index + 1))}>
                                            {item['name']}
                                        </button>
                                    )}
                                </Fragment>
                            ))}
                        </nav>
                        {hasBusinessAccess && (
                            <button
                                aria-disabled={!canManageFolders || undefined}
                                onClick={() => {
                                    if (!allowFolderChange()) return;
                                    setEdit(undefined);
                                    setName('');
                                    setForm('folder');
                                }}
                            >
                                新建文件夹
                            </button>
                        )}
                        <button
                            className="library-primary"
                            disabled={Boolean(pendingBinding)}
                            aria-disabled={!canUpload || undefined}
                            onClick={() => {
                                if (!canUpload) return setMessage('当前会话未开放资料上传');
                                resetUploadDraft();
                                setMessage('');
                                setUploadRoot(trail[0]?.['folder_id'] ?? '');
                                setUploadPath(trail.slice(1));
                                setForm('upload');
                            }}
                        >
                            上传到目录
                        </button>
                        {hasBusinessAccess && activeFolder && trail.length === 1 && (
                            <button
                                aria-disabled={!canManageFolders || undefined}
                                onClick={() => {
                                    if (!allowFolderChange()) return;
                                    setEdit(activeFolder);
                                    setName(activeFolder['name']);
                                    setTarget('');
                                    setForm('folder');
                                }}
                            >
                                母菜单更名
                            </button>
                        )}
                        <button onClick={refresh}>刷新列表</button>
                    </div>
                    {canManageFolders && form === 'folder' && (
                        <section>
                            <label>
                                目录名称
                                <input value={name} onChange={(e) => setName(e.target.value)} />
                            </label>
                            {!edit ? (
                                <button disabled={!name.trim()} onClick={() => perform(() => saveFolder())}>
                                    新建目录
                                </button>
                            ) : (
                                <>
                                    <button disabled={!name.trim()} onClick={() => perform(() => saveFolder({ name }))}>
                                        保存目录名称
                                    </button>
                                    <label>
                                        目标父目录 ID（留空移至根）
                                        <input value={target} onChange={(e) => setTarget(e.target.value)} />
                                    </label>
                                    <button
                                        onClick={() =>
                                            perform(() =>
                                                saveFolder({
                                                    parent_id: target.trim() || null,
                                                }),
                                            )
                                        }
                                    >
                                        移动目录
                                    </button>
                                    <button
                                        data-admin-remove
                                        onClick={() => {
                                            if (confirm('归档目录 ' + edit.name + '？')) {
                                                void perform(() => saveFolder({ archived: true }));
                                            }
                                        }}
                                    >
                                        归档目录
                                    </button>
                                    <button
                                        onClick={() => {
                                            setEdit(undefined);
                                            setName('');
                                        }}
                                    >
                                        取消维护
                                    </button>
                                    <small>目录 ID：{edit['folder_id']}</small>
                                </>
                            )}
                        </section>
                    )}
                    <Modal
                        open={form === 'upload'}
                        title="新建资料"
                        width={720}
                        confirmLoading={busy}
                        okText="保存资料"
                        cancelText="取消"
                        cancelButtonProps={{ autoInsertSpace: false }}
                        okButtonProps={{ className: 'admin-primary-gradient', disabled: isUploadDisabled }}
                        onOk={() => void perform(uploadFile)}
                        onCancel={() => {
                            if (
                                !busy &&
                                (!(
                                    upload ||
                                    description ||
                                    fileTitle ||
                                    purpose !== 'general' ||
                                    uploadCourse ||
                                    uploadDestination !== (folder?.folder_id ?? '')
                                ) ||
                                    confirm('放弃未保存的资料？'))
                            ) {
                                resetUploadDraft();
                                setMessage('');
                                setForm(undefined);
                            }
                        }}
                    >
                        <div className="library-upload-form" inert={busy}>
                            <div className="library-upload-location">
                                <label>
                                    母菜单
                                    <select
                                        aria-label="母菜单"
                                        value={uploadRoot}
                                        onChange={(e) => {
                                            setUploadRoot(e.target.value);
                                            setUploadPath([]);
                                        }}
                                    >
                                        <option value="">资料云盘根目录</option>
                                        {roots?.page?.items.map((item) => (
                                            <option key={item['folder_id']} value={item['folder_id']}>
                                                {item['name']}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                {uploadRoot && (
                                    <label>
                                        保存位置 ·{' '}
                                        {uploadPath.map((item) => item['name']).join(' / ') || '母菜单根目录'}
                                        <select
                                            value=""
                                            onChange={(e) => {
                                                const child = uploadFolders?.page?.items.find(
                                                    (item) => item['folder_id'] === e.target.value,
                                                );
                                                if (child) setUploadPath([...uploadPath, child]);
                                            }}
                                        >
                                            <option value="">选择子目录</option>
                                            {uploadFolders?.page?.items.map((item) => (
                                                <option key={item['folder_id']} value={item['folder_id']}>
                                                    {item['name']}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                                {!!uploadPath.length && (
                                    <button data-admin-back="" onClick={() => setUploadPath(uploadPath.slice(0, -1))}>
                                        返回上一级保存位置
                                    </button>
                                )}
                                {uploadFolders?.error && <p role="alert">{uploadFolders.error}</p>}
                            </div>
                            <label>
                                名称
                                <input
                                    placeholder="选择文件后自动填写，可重命名"
                                    value={fileTitle}
                                    maxLength={180}
                                    onChange={(e) => setFileTitle(e.target.value)}
                                />
                            </label>
                            <label className="library-upload-file">
                                本机文件（最多 10 MiB）
                                <input
                                    type="file"
                                    key={String(form)}
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        setUpload(file);
                                        setUploadUncertain(false);
                                        setMessage('');
                                        setFileTitle(file?.name.slice(0, 180) ?? '');
                                    }}
                                />
                            </label>
                            {upload && upload.size > MAX_UPLOAD_BYTES && (
                                <p role="alert">文件超过 10 MiB，请重新选择。</p>
                            )}
                            <label>
                                用途
                                <select
                                    value={purpose}
                                    onChange={(e) => {
                                        setPurpose(e.target.value);
                                        setUploadCourse(undefined);
                                    }}
                                >
                                    <option value="general">普通资料</option>
                                    <option value="avatar">头像</option>
                                    <option value="template">模板</option>
                                </select>
                            </label>
                            <label>
                                资料说明（选填）
                                <textarea
                                    rows={3}
                                    maxLength={2000}
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                />
                            </label>
                            {form === 'upload' && hasBusinessAccess && purpose === 'general' && (
                                <UploadCoursePicker onChange={setUploadCourse} value={uploadCourse} />
                            )}
                            {message && <p role="status">{message}</p>}
                        </div>
                    </Modal>
                    {form === 'folder' && <button onClick={() => setForm(undefined)}>收起表单</button>}
                    <p className="library-summary">
                        {query
                            ? '跨目录搜索结果 · 选择文件定位'
                            : '文件 ' +
                              visibleFiles.length +
                              ' / ' +
                              (activeFolder?.['file_count'] ?? pageFiles.length) +
                              ' 份'}
                        {updateDate && ' · 文件夹不参与日期筛选'}
                    </p>
                    <div className="library-table roster-panel">
                        <table className="roster-table">
                            <thead>
                                <tr>
                                    <th>名称</th>
                                    <th>所属学习路线</th>
                                    <th>关联课程 / 内容</th>
                                    <th>
                                        <ColumnFilter label="更新日期" active={!!updateDate}>
                                            <label>
                                                筛选文件更新日期
                                                <input
                                                    type="date"
                                                    value={updateDate}
                                                    onChange={(event) => setUpdateDate(event.target.value)}
                                                />
                                            </label>
                                        </ColumnFilter>
                                    </th>
                                    <th>
                                        <button
                                            onClick={() =>
                                                setSizeOrder(
                                                    sizeOrder === 'asc'
                                                        ? 'desc'
                                                        : sizeOrder === 'desc'
                                                          ? undefined
                                                          : 'asc',
                                                )
                                            }
                                            aria-label="按文件大小排序"
                                        >
                                            大小 {sizeOrder === 'asc' ? '↑' : sizeOrder === 'desc' ? '↓' : '↕'}
                                        </button>
                                    </th>
                                    <th>操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                {!query &&
                                    dirs['items'].map((item) => (
                                        <tr key={item['folder_id']}>
                                            <td>
                                                <button
                                                    title={item['name']}
                                                    onClick={() => navigateTo([...trail, item])}
                                                >
                                                    <FolderOutlined className="library-folder" aria-hidden="true" />
                                                    <span>{item['name']}</span>
                                                </button>
                                            </td>
                                            <td>—</td>
                                            <td>{folderCounts(item)}</td>
                                            <td>—</td>
                                            <td>—</td>
                                            <td>
                                                {hasBusinessAccess && (
                                                    <button
                                                        aria-disabled={!canManageFolders || undefined}
                                                        onClick={() => {
                                                            if (!allowFolderChange()) return;
                                                            setEdit(item);
                                                            setName(item['name']);
                                                            setTarget(item['parent_id'] ?? '');
                                                            setForm('folder');
                                                        }}
                                                    >
                                                        维护 {item['name']}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                {visibleFiles.map((item) => {
                                    const isLocated = item['file_id'] === locatedId;
                                    const count = item['reference_count'];

                                    return (
                                        <tr key={item['file_id']} className={isLocated ? 'library-located' : undefined}>
                                            <td>
                                                <button
                                                    title={item['title']}
                                                    ref={isLocated ? locatedButton : undefined}
                                                    onClick={() => openFile(item)}
                                                >
                                                    <span>{item['title']}</span>
                                                </button>
                                            </td>
                                            <td>—</td>
                                            <td>{count == null ? '—' : count + ' 项可见引用'}</td>
                                            <td>{item['updated_at']?.slice(0, 10) ?? '—'}</td>
                                            <td>{item['size_bytes']} B</td>
                                            <td>
                                                <button onClick={() => openFile(item)}>
                                                    {query ? '定位' : '详情'}
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        <div ref={sentinel} className="library-load-status">
                            {dirs['pending'] && <p role="status">正在读取目录…</p>}
                            {files['pending'] && <p role="status">正在读取文件…</p>}
                            {dirs['error'] && (
                                <p role="alert">
                                    目录读取失败：{dirs['error']} <button onClick={dirs['load']}>重试读取目录</button>
                                </p>
                            )}
                            {files['error'] && (
                                <p role="alert">
                                    文件读取失败：{files['error']} <button onClick={files['load']}>重试读取文件</button>
                                </p>
                            )}
                            {dirs['loadedAll'] && files['loadedAll'] && (
                                <>
                                    {!dirs['items'].length && !visibleFiles.length && (
                                        <p>
                                            {query
                                                ? '未找到匹配文件'
                                                : updateDate
                                                  ? '没有符合日期条件的文件'
                                                  : '当前目录为空'}
                                        </p>
                                    )}
                                    {locatedId && !targetFound && <p role="status">目标文件已不在此目录。</p>}
                                    <div className="library-end">我也是有底线的</div>
                                </>
                            )}
                        </div>
                    </div>
                </div>
                {detail && (
                    <FilePanel
                        key={detail['file_id']}
                        file={detail}
                        run={perform}
                        location={detailLocation}
                        busy={busy}
                        onChanged={async (result) => {
                            setFileRevision((value) => value + 1);
                            if (result === 'archived') {
                                setDetail(undefined);
                                return;
                            }

                            // 写入回执不含课程使用记录。详情暂不可读时也要保留已确认的版本。
                            if (result) setDetail({ ...result, course_usages: null });
                            await readDetails(
                                async (signal) => {
                                    const current = await refreshLibraryFile(result ?? detail, signal);
                                    const location =
                                        current['folder_id'] !== detail['folder_id']
                                            ? formatLocation(await readFolderPath(current['folder_id'], signal))
                                            : undefined;

                                    return { current, location };
                                },
                                ({ current, location }) => {
                                    if (location !== undefined) setDetailLocation(location);
                                    setDetail(current);
                                },
                            );
                        }}
                        onClose={() => setDetail(undefined)}
                    />
                )}
            </fieldset>
            {pendingBinding && (
                <section aria-label="课程草稿绑定结果">
                    <p role="alert">资料已上传，课程绑定未确认。{bindingError}</p>
                    <p>
                        {pendingBinding.file.title} · {pendingBinding.course.name}
                    </p>
                    <button
                        disabled={busy}
                        onClick={() =>
                            void perform(async () => {
                                await applyBinding(pendingBinding);
                                const current = detail;
                                if (current?.file_id === pendingBinding.file.file_id) {
                                    await readDetails((signal) => refreshLibraryFile(current, signal), setDetail);
                                }
                            })
                        }
                    >
                        重试绑定
                    </button>{' '}
                    <button disabled={busy} onClick={() => setPendingBinding(undefined)}>
                        关闭提示
                    </button>
                </section>
            )}
            <p role="status">{busy ? '处理中…' : message}</p>
        </main>
    );
}
