/** 原型首行学员的详情，包含与名单相同的当前学习进度。 */
import type { StudentDetail } from './model';

/** 为原型评审所用的首行学员补齐课程、动态与徽章。 */
export function enrichPrototypeLearner(student: StudentDetail | null): StudentDetail | null {
    if (student?.id !== 'prototype-learner-01') return student;
    return {
        ...student,
        account: '202600101',
        grade: '2026级',
        department: '组织部',
        route: '初阶默认学习路线',
        stage: '初阶',
        tutor: '陈嘉禾',
        currentCourse: '51单片机学习',
        percent: 68,
        courses: [
            {
                id: 'course:%E5%88%9D%E9%98%B6-false:n2',
                name: 'C语言',
                version: 1,
                tutor: '王若宁',
                state: 'completed',
                percent: 100,
                chapters: [
                    {
                        id: 'chapter-1',
                        name: '开发环境与首个程序',
                        percent: null,
                        tasks: [
                            { id: 'task-2', name: '配置编译器并运行Hello World。', done: null },
                            { id: 'task-3', name: '修改输出内容并排查一处编译错误。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-4',
                        name: '变量与基本数据类型',
                        percent: null,
                        tasks: [
                            { id: 'task-5', name: '声明变量并输出各类型的大小。', done: null },
                            { id: 'task-6', name: '比较整数除法与浮点除法的结果。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-7',
                        name: '运算符与表达式',
                        percent: null,
                        tasks: [
                            { id: 'task-8', name: '编写温度换算程序。', done: null },
                            { id: 'task-9', name: '用括号验证混合表达式的计算顺序。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-10',
                        name: '标准输入与输出',
                        percent: null,
                        tasks: [
                            { id: 'task-11', name: '读取两组数值并输出计算结果。', done: null },
                            { id: 'task-12', name: '检查输入失败并给出提示。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-13',
                        name: '条件判断与分支',
                        percent: null,
                        tasks: [
                            { id: 'task-14', name: '用if编写成绩等级判断。', done: null },
                            { id: 'task-15', name: '用switch实现简易菜单。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-16',
                        name: '循环与迭代',
                        percent: null,
                        tasks: [
                            { id: 'task-17', name: '分别用for和while求累加和。', done: null },
                            { id: 'task-18', name: '编写带退出选项的循环菜单。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-19',
                        name: '一维数组与数据统计',
                        percent: null,
                        tasks: [
                            { id: 'task-20', name: '计算数组的最大值与平均值。', done: null },
                            { id: 'task-21', name: '实现数组元素的查找与排序。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-22',
                        name: '二维数组与矩阵',
                        percent: null,
                        tasks: [
                            { id: 'task-23', name: '编写矩阵转置程序。', done: null },
                            { id: 'task-24', name: '计算两组同尺寸矩阵的和。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-25',
                        name: '字符数组与字符串',
                        percent: null,
                        tasks: [
                            { id: 'task-26', name: '读取带空格文本并统计字符数。', done: null },
                            { id: 'task-27', name: '实现字符串比较并检查缓冲区边界。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-28',
                        name: '函数与模块划分',
                        percent: null,
                        tasks: [
                            { id: 'task-29', name: '将计算器拆分为多个函数。', done: null },
                            { id: 'task-30', name: '使用头文件声明并调用自定义函数。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-31',
                        name: '指针与地址访问',
                        percent: null,
                        tasks: [
                            { id: 'task-32', name: '用指针遍历数组。', done: null },
                            { id: 'task-33', name: '通过指针参数交换两个变量。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-34',
                        name: '结构体与枚举',
                        percent: null,
                        tasks: [
                            { id: 'task-35', name: '定义传感器读数结构体。', done: null },
                            { id: 'task-36', name: '用枚举管理设备运行模式。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-37',
                        name: '文件读写与错误处理',
                        percent: null,
                        tasks: [
                            { id: 'task-38', name: '将测量数据写入文本文件。', done: null },
                            { id: 'task-39', name: '读取文件并处理打开失败或格式错误。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-40',
                        name: '位运算与嵌入式编程练习',
                        percent: null,
                        tasks: [
                            { id: 'task-41', name: '用掩码设置、清除并读取指定位。', done: null },
                            { id: 'task-42', name: '解析一组模拟串口字节并输出校验结果。', done: null },
                        ],
                    },
                ],
            },
            {
                id: 'course:%E5%88%9D%E9%98%B6-false:n1',
                name: '51设计焊接',
                version: 1,
                state: 'not-started',
                percent: 0,
                chapters: [
                    {
                        id: 'chapter-43',
                        name: 'PCB设计',
                        percent: null,
                        tasks: [
                            { id: 'task-44', name: '绘制电源、时钟、复位与下载接口原理图。', done: null },
                            { id: 'task-45', name: '检查ERC与DRC并导出制造文件及物料清单。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-46',
                        name: '焊接',
                        percent: null,
                        tasks: [
                            { id: 'task-47', name: '核对极性与封装后完成焊接及外观检查。', done: null },
                            { id: 'task-48', name: '限流上电测量电源并下载闪灯程序验证。', done: null },
                        ],
                    },
                ],
            },
            {
                id: 'course:%E5%88%9D%E9%98%B6-false:n4',
                name: '51单片机学习',
                version: 1,
                tutor: '陈嘉禾',
                state: 'learning',
                percent: 68,
                chapters: [
                    {
                        id: 'chapter-49',
                        name: '51架构与开发流程',
                        percent: null,
                        tasks: [
                            { id: 'task-50', name: '查阅引脚与存储器说明。', done: null },
                            { id: 'task-51', name: '新建工程并下载LED闪烁程序。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-52',
                        name: 'GPIO与LED控制',
                        percent: null,
                        tasks: [
                            { id: 'task-53', name: '编写流水灯程序。', done: null },
                            { id: 'task-54', name: '测量端口电平并核对有效电平。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-55',
                        name: '独立按键与消抖',
                        percent: null,
                        tasks: [
                            { id: 'task-56', name: '读取按键并切换LED状态。', done: null },
                            { id: 'task-57', name: '加入消抖处理并测试长按行为。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-58',
                        name: '数码管与动态扫描',
                        percent: null,
                        tasks: [
                            { id: 'task-59', name: '编写段码表显示指定数字。', done: null },
                            { id: 'task-60', name: '调节扫描周期并检查显示稳定性。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-61',
                        name: '定时器与计数',
                        percent: null,
                        tasks: [
                            { id: 'task-62', name: '计算并配置定时器初值。', done: null },
                            { id: 'task-63', name: '实现毫秒计时与周期闪灯。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-64',
                        name: '中断与事件响应',
                        percent: null,
                        tasks: [
                            { id: 'task-65', name: '配置外部中断响应按键。', done: null },
                            { id: 'task-66', name: '用volatile管理中断共享标志并验证。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-67',
                        name: 'UART串口通信',
                        percent: null,
                        tasks: [
                            { id: 'task-68', name: '设置波特率并向串口助手发送数据。', done: null },
                            { id: 'task-69', name: '接收字符命令控制LED。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-70',
                        name: 'I2C与外部存储',
                        percent: null,
                        tasks: [
                            { id: 'task-71', name: '根据器件手册实现I2C读写。', done: null },
                            { id: 'task-72', name: '写入并回读EEPROM数据验证一致性。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-73',
                        name: '传感器与执行器',
                        percent: null,
                        tasks: [
                            { id: 'task-74', name: '读取温度传感器并显示数值。', done: null },
                            { id: 'task-75', name: '设置阈值驱动蜂鸣器并验证触发逻辑。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-76',
                        name: '综合应用与模块联调',
                        percent: null,
                        tasks: [
                            { id: 'task-77', name: '完成温度采集、显示与阈值报警大作业。', done: null },
                            { id: 'task-78', name: '测试按键和串口交互并整理接线与程序说明。', done: null },
                        ],
                    },
                ],
            },
            {
                id: 'course:%E5%88%9D%E9%98%B6-false:n5',
                name: 'STM32绘制与焊接',
                version: 1,
                state: 'not-started',
                percent: 0,
                chapters: [
                    {
                        id: 'chapter-79',
                        name: 'PCB设计',
                        percent: null,
                        tasks: [
                            { id: 'task-80', name: '绘制供电、去耦、复位、时钟和SWD接口。', done: null },
                            { id: 'task-81', name: '完成布局布线与DRC并核对制造文件及物料清单。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-82',
                        name: '焊接',
                        percent: null,
                        tasks: [
                            { id: 'task-83', name: '检查细间距引脚焊点并测量电源对地阻值。', done: null },
                            { id: 'task-84', name: '限流上电并通过SWD下载闪灯程序验证。', done: null },
                        ],
                    },
                ],
            },
            {
                id: 'course:%E5%88%9D%E9%98%B6-false:n8',
                name: 'STM32学习',
                version: 1,
                state: 'not-started',
                percent: 0,
                chapters: [
                    {
                        id: 'chapter-85',
                        name: '内核与工程搭建',
                        percent: null,
                        tasks: [
                            { id: 'task-86', name: '查阅芯片资源与引脚复用表。', done: null },
                            { id: 'task-87', name: '生成工程并通过调试器运行首个程序。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-88',
                        name: '时钟树与GPIO',
                        percent: null,
                        tasks: [
                            { id: 'task-89', name: '配置时钟并核对系统频率。', done: null },
                            { id: 'task-90', name: '驱动LED并读取按键电平。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-91',
                        name: '外部中断与按键事件',
                        percent: null,
                        tasks: [
                            { id: 'task-92', name: '配置EXTI并记录按键事件。', done: null },
                            { id: 'task-93', name: '用定时消抖避免重复触发。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-94',
                        name: '定时器与PWM输出',
                        percent: null,
                        tasks: [
                            { id: 'task-95', name: '计算分频及重装载参数。', done: null },
                            { id: 'task-96', name: '调节PWM占空比控制LED亮度。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-97',
                        name: 'USART与通信协议',
                        percent: null,
                        tasks: [
                            { id: 'task-98', name: '通过USART收发带帧头的数据。', done: null },
                            { id: 'task-99', name: '加入长度与校验检查并测试异常帧。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-100',
                        name: 'ADC与DMA采样',
                        percent: null,
                        tasks: [
                            { id: 'task-101', name: '采集已知电压并换算为实际数值。', done: null },
                            { id: 'task-102', name: '使用DMA缓冲区统计采样结果。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-103',
                        name: 'I2C与SPI外设',
                        percent: null,
                        tasks: [
                            { id: 'task-104', name: '通过I2C读取传感器寄存器。', done: null },
                            { id: 'task-105', name: '通过SPI读写外部器件并核对返回值。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-106',
                        name: '采样调度与数据缓冲',
                        percent: null,
                        tasks: [
                            { id: 'task-107', name: '用定时器触发固定频率采样。', done: null },
                            { id: 'task-108', name: '实现环形缓冲区并检测溢出。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-109',
                        name: '低功耗与故障定位',
                        percent: null,
                        tasks: [
                            { id: 'task-110', name: '配置睡眠唤醒并比较电流变化。', done: null },
                            { id: 'task-111', name: '利用断点和寄存器定位一处外设配置错误。', done: null },
                        ],
                    },
                    {
                        id: 'chapter-112',
                        name: '综合采集系统联调',
                        percent: null,
                        tasks: [
                            { id: 'task-113', name: '完成定时采样、滤波与串口上传大作业。', done: null },
                            { id: 'task-114', name: '验证采样率、数据连续性和异常恢复并整理说明。', done: null },
                        ],
                    },
                ],
            },
        ],
        events: [
            { id: 'progress', at: '2026-10-19T18:40:00+08:00', label: '更新 51 单片机学习进度', actor: '学员更新' },
            { id: 'report', at: '2026-10-16T14:20:00+08:00', label: '助教确认 C 语言汇报通过', actor: '王若宁' },
            { id: 'complete', at: '2026-10-15T20:10:00+08:00', label: '完成 C 语言程序设计学习', actor: '学员更新' },
            { id: 'route', at: '2026-09-10T09:30:00+08:00', label: '加入初阶默认学习路线', actor: '系统分配' },
        ],
        badges: [
            {
                id: 'growth',
                name: '学习之星',
                icon: 'star',
                earnedAt: '2026-10-15T20:10:00+08:00',
                description: '保持学习热情，认真推进课程与实践任务。',
            },
            {
                id: 'practice',
                name: '实践达人',
                icon: 'practice',
                earnedAt: '2026-10-16T14:20:00+08:00',
                description: '在动手实践中积极探索，积累工程学习经验。',
            },
            {
                id: 'team',
                name: '协作伙伴',
                icon: 'team',
                earnedAt: '2026-10-19T18:40:00+08:00',
                description: '主动协作与分享，共同解决学习中的问题。',
            },
        ],
    };
}
