// 注册后台登录、会话保护和业务页面路由。

import '../shared/admin-action-colors.css';
import '../shared/admin-back.css';
import '../shared/admin-dialogs.css';
import '../shared/admin-layout.css';
import { createBrowserRouter, createRoutesFromElements, Navigate, Route } from 'react-router';
import LoginPage from '../features/auth/LoginPage';
import { AccountManagement } from '../features/auth/AccountManagement';
import RequireAdmin from '../features/auth/RequireAdmin';
import AdminLayout from '../layouts/admin/AdminLayout';
import DashboardPage from '../admin-pages/dashboard/DashboardPage';
import { AdminNotFound } from '../admin-pages/AdminPageHeading';
import {
    dashboardPath,
    demoLearningPath,
    learningPath,
    learningProgressPath,
    learningStudentPath,
    sharedLearningPath,
} from './navigation';

// 按需加载共享学习工作区。
// @returns React Router 页面组件。
async function loadLearningRoute() {
    const { default: Component } = await import('../admin-pages/learning/SharedLearningWorkspace');

    return { Component };
}

// 已登录的业务页面共享后台外壳，未知路径进入管理端的未找到页。
export const router = createBrowserRouter(
    createRoutesFromElements(
        <>
            <Route index element={<LoginPage landingPath={dashboardPath} />} />
            <Route path="/login" element={<LoginPage landingPath={dashboardPath} />} />
            <Route element={<RequireAdmin />}>
                <Route element={<AdminLayout />}>
                    <Route path={dashboardPath} element={<DashboardPage />} />
                    <Route path={learningPath} lazy={loadLearningRoute} />
                    <Route path={demoLearningPath} element={<Navigate to={learningPath} replace />} />
                    <Route path={sharedLearningPath} lazy={loadLearningRoute} />
                    <Route
                        path={learningProgressPath}
                        lazy={async () => {
                            const { LearningProgressList: Component } =
                                await import('../features/learning-progress/LearningProgressPage');
                            return { Component };
                        }}
                    />
                    <Route
                        path={learningStudentPath}
                        lazy={async () => {
                            const { LearningStudentDetail: Component } =
                                await import('../features/learning-progress/LearningProgressPage');
                            return { Component };
                        }}
                    />
                    <Route path="/people/members" element={<AccountManagement kind="members" />} />
                    <Route path="/people/admins" element={<AccountManagement kind="admin-accounts" />} />
                    <Route
                        path="/people/departments"
                        lazy={async () => {
                            const { OrganizationsPage: Component } = await import('../features/organizations');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/people/tutors"
                        lazy={async () => {
                            const { TeachingAssistantsPage: Component } = await import('../features/organizations');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/certifications"
                        lazy={async () => {
                            const { CertificationPage: Component } = await import('../features/certifications');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/badges"
                        lazy={async () => {
                            const { BadgePage: Component } = await import('../features/certifications');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/notices"
                        lazy={async () => {
                            const { NotificationsPage: Component } = await import('../features/engagement');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/documents"
                        lazy={async () => {
                            const { LibraryPage: Component } = await import('../features/engagement');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/people/seating"
                        lazy={async () => {
                            const { SeatingPage: Component } = await import('../features/seating/SeatingPage');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/agents"
                        lazy={async () => {
                            const { AgentPage: Component } = await import('../features/agent/AgentPage');

                            return { Component };
                        }}
                    />
                    <Route
                        path="/settings"
                        lazy={async () => {
                            const { PersonalSettingsPage: Component } =
                                await import('../features/auth/PersonalSettingsPage');

                            return { Component };
                        }}
                    />
                    <Route path="*" element={<AdminNotFound />} />
                </Route>
            </Route>
        </>,
    ),
);
