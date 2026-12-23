// 维护目录、搜索、文件版本、上传和引用状态。
import { useEffect, useRef, useState } from 'react';
import { useLatestRead } from '../../../shared/useLatestRead';
import { useAdminSession } from '../../auth/session';
import { type LibraryFile, MAX_UPLOAD_BYTES, refreshLibraryFile, uploadLibraryFile } from '../libraryFiles';
import { bindUploadedFile, type CourseChoice } from '../uploadCourseBinding';
import { readData, requestResource, useListing } from '../transport';
import { useLibraryPages } from '../useLibraryPages';
import {
    PAGE_SIZE,
    type Folder,
    type ListedFile,
    identifyFolder,
    identifyFile,
    readFolderPath,
    formatLocation,
} from './folders';

// 维护目录、搜索、文件版本、上传和引用状态。
export function useLibrary() {
    const { identity } = useAdminSession();
    const hasBusinessAccess = identity.write_capabilities?.['business_admin'] === true;
    const canManageFolders = hasBusinessAccess && identity.write_capabilities?.['library_folder_write'] === true;
    const canUpload = identity.write_capabilities?.['library_file_write'] === true;
    const readDetails = useLatestRead();
    const [archiveOpen, setArchiveOpen] = useState(false);
    const [trail, setTrail] = useState<Folder[]>([]);
    const [term, setTerm] = useState('');
    const [locatedId, setLocatedId] = useState<string>();
    const [detailLocation, setDetailLocation] = useState('资料云盘');
    const sentinel = useRef<HTMLDivElement>(null);
    const locatedButton = useRef<HTMLButtonElement>(null);
    const needsFocus = useRef(false);
    const [folderRevision, setFolderRevision] = useState(0);
    const [fileRevision, setFileRevision] = useState(0);
    const [detail, setDetail] = useState<LibraryFile>();
    const [edit, setEdit] = useState<Folder>();
    const [name, setName] = useState('');
    const [target, setTarget] = useState('');
    const [upload, setUpload] = useState<File>();
    const [isUploadUncertain, setUploadUncertain] = useState(false);
    const [fileTitle, setFileTitle] = useState('');
    const [description, setDescription] = useState('');
    const [uploadRoot, setUploadRoot] = useState('');
    const [uploadPath, setUploadPath] = useState<Folder[]>([]);
    const [purpose, setPurpose] = useState('general');
    const [uploadCourse, setUploadCourse] = useState<CourseChoice>();
    const [pendingBinding, setPendingBinding] = useState<{ file: LibraryFile; course: CourseChoice }>();
    const [bindingError, setBindingError] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState<'folder' | 'upload'>();
    const [sizeOrder, setSizeOrder] = useState<'asc' | 'desc'>();
    const [updateDate, setUpdateDate] = useState('');
    const folder = trail.at(-1);
    // 母菜单始终读取根目录，和下方表格的目录、分页无关。
    const roots = useListing<Folder>('library/folders?offset=0&limit=100', folderRevision + fileRevision, true);
    const folderId = folder?.['folder_id'];
    const countKey = folderId + ':' + folderRevision + ':' + fileRevision;
    const [nestedCounts, setNestedCounts] = useState<{ key: string; folder?: Folder }>();
    const activeFolder =
        trail.length === 1
            ? roots?.page?.items.find((item) => item['folder_id'] === folderId)
            : nestedCounts?.['key'] === countKey
              ? nestedCounts['folder']
              : undefined;
    const isNested = trail.length > 1;

    useEffect(() => {
        if (!folderId || !isNested) return;
        const controller = new AbortController();

        requestResource('library/folders/' + folderId + '/path', { signal: controller.signal })
            .then(async (response) => {
                const path: Folder[] = await response.json();

                if (!controller.signal.aborted) setNestedCounts({ key: countKey, folder: path.at(-1) });
            })
            .catch(() => {
                if (!controller.signal.aborted) setNestedCounts({ key: countKey });
            });

        return () => controller.abort();
    }, [countKey, folderId, isNested]);

    const uploadDestination = uploadPath.at(-1)?.['folder_id'] ?? uploadRoot;
    const uploadFolders = useListing<Folder>(
        form === 'upload' && uploadDestination ? 'library/folders?limit=100&parent_id=' + uploadDestination : null,
        folderRevision,
    );
    const query = term.trim();
    const directory = folderId ? '&parent_id=' + encodeURIComponent(folderId) : '';
    const dirs = useLibraryPages<Folder>(
        query ? null : 'library/folders?limit=' + PAGE_SIZE + directory,
        folderRevision + fileRevision,
        identifyFolder,
    );
    const scope = query
        ? 'q=' + encodeURIComponent(query)
        : folderId
          ? 'folder_id=' + encodeURIComponent(folderId)
          : 'root_only=true';
    const files = useLibraryPages<ListedFile>(
        'library/files?' + scope + '&include_references=true&limit=' + PAGE_SIZE,
        fileRevision,
        identifyFile,
    );
    const targetFound = !!locatedId && files['items'].some((item) => identifyFile(item) === locatedId);
    const loadFolders = !dirs['error'] && !dirs['pending'] && dirs['hasMore'] ? dirs['load'] : undefined;
    const loadFiles = !files['error'] && !files['pending'] && files['hasMore'] ? files['load'] : undefined;
    const scanFiles = (!!locatedId && !targetFound) || !!updateDate || !!sizeOrder;

    useEffect(() => {
        if (!sentinel.current || (!loadFolders && !loadFiles)) return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                loadFolders?.();
                loadFiles?.();
            },
            { rootMargin: '0px 0px 240px' },
        );

        observer.observe(sentinel.current);
        return () => observer.disconnect();
    }, [loadFiles, loadFolders]);

    useEffect(() => {
        if (scanFiles) loadFiles?.();
    }, [scanFiles, loadFiles]);

    useEffect(() => {
        if (!targetFound || !locatedButton.current || !needsFocus.current || busy) return;
        needsFocus.current = false;
        locatedButton.current.scrollIntoView({ block: 'center' });
        locatedButton.current.focus({ preventScroll: true });
    }, [busy, targetFound]);

    function navigateTo(path: Folder[]) {
        setSizeOrder(undefined);
        setUpdateDate('');
        setNestedCounts(undefined);
        setTrail(path);
        setForm(undefined);
        setEdit(undefined);
        setName('');
        setLocatedId(undefined);
        needsFocus.current = false;
        setDetail(undefined);
        setTerm('');
    }

    async function perform(action: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setMessage('');
        try {
            await action();
        } catch (error) {
            setMessage(String(error));
        } finally {
            setBusy(false);
        }
    }

    function refresh() {
        setFolderRevision((value) => value + 1);
        setFileRevision((value) => value + 1);
    }

    // 保留原目录入口，读会话在打开维护表单前复用页面提示。
    function allowFolderChange() {
        if (!canManageFolders) setMessage('当前会话未开放目录维护');
        return canManageFolders;
    }

    async function saveFolder(change?: object) {
        if (!canManageFolders) throw new Error('当前会话未开放目录维护');
        if (change && edit) {
            await readData('library/folders/' + edit['folder_id'], 'PATCH', {
                expected_version: edit['version'],
                ...change,
            });
        } else {
            await readData('library/folders', 'POST', {
                name,
                kind: folder?.kind ?? 'custom',
                parent_id: folder?.folder_id ?? null,
            });
        }
        setEdit(undefined);
        setName('');
        setForm(undefined);
        setMessage('目录已更新');
        setFolderRevision((value) => value + 1);
    }

    function resetUploadDraft() {
        setUpload(undefined);
        setUploadUncertain(false);
        setFileTitle('');
        setDescription('');
        setPurpose('general');
        setUploadCourse(undefined);
    }

    async function applyBinding(binding: { file: LibraryFile; course: CourseChoice }) {
        setBindingError('');
        try {
            await bindUploadedFile(binding.file, binding.course);
            setPendingBinding(undefined);
            setMessage('上传成功，已绑定到课程草稿。');
            return true;
        } catch (error) {
            setPendingBinding(binding);
            setBindingError(String(error));
            return false;
        }
    }

    async function uploadFile() {
        if (!canUpload) throw new Error('当前会话未开放资料上传');
        if (!upload || isUploadUncertain) return;
        const result = await uploadLibraryFile(upload, {
            purpose,
            title: fileTitle.trim(),
            description: description.trim(),
            folder_id: uploadDestination || null,
        });

        if (result['state'] !== 'confirmed') {
            // 列表中的同名文件不能证明本次创建成功，也不能用来绑定课程。
            setUploadUncertain(true);
            setFileRevision((value) => value + 1);
            setMessage('上传结果未确认，请先核对目标目录。若仍需上传，请重新选择文件。');
            return;
        }

        const saved = result['file'];
        const rootFolder = roots?.page?.items.find((item) => item['folder_id'] === uploadRoot);
        navigateTo(rootFolder ? [rootFolder, ...uploadPath] : []);
        resetUploadDraft();
        setFileRevision((value) => value + 1);
        setMessage('上传成功');
        if (hasBusinessAccess && purpose === 'general' && uploadCourse) {
            if (!(await applyBinding({ file: saved, course: uploadCourse }))) return;
        }
        try {
            setDetailLocation(
                [rootFolder, ...uploadPath]
                    .filter(Boolean)
                    .map((item) => item?.['name'])
                    .join(' / ') || '资料云盘',
            );
            await readDetails((signal) => refreshLibraryFile(saved, signal), setDetail);
        } catch (error) {
            setMessage('上传成功，详情读取失败：' + String(error));
        }
    }

    const isUploadDisabled = !upload || isUploadUncertain || upload.size > MAX_UPLOAD_BYTES || !fileTitle.trim();
    const pageFiles = files['items'];
    const visibleFiles = pageFiles.filter((item) => !updateDate || item['updated_at']?.slice(0, 10) === updateDate);

    if (sizeOrder) {
        visibleFiles.sort((left, right) => (left['size_bytes'] - right['size_bytes']) * (sizeOrder === 'asc' ? 1 : -1));
    }

    function openFile(file: LibraryFile) {
        return perform(async () => {
            await readDetails(
                async (signal) => {
                    const current = await readData<LibraryFile>(
                        'library/files/' + file['file_id'],
                        'GET',
                        undefined,
                        signal,
                    );
                    const path =
                        current['folder_id'] === (folderId ?? null)
                            ? trail
                            : await readFolderPath(current['folder_id'], signal);

                    return { current, path };
                },
                ({ current, path }) => {
                    if (query) {
                        navigateTo(path);
                        needsFocus.current = true;
                        setLocatedId(current['file_id']);
                        return;
                    }

                    setDetailLocation(formatLocation(path));
                    setDetail(current);
                },
            );
        });
    }

    function changeSearch(value: string) {
        setTerm(value);
        setDetail(undefined);
        setLocatedId(undefined);
        setUpdateDate('');
        setSizeOrder(undefined);
        needsFocus.current = false;
    }

    return {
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
        cancelFocus: () => {
            needsFocus.current = false;
        },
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
    };
}
