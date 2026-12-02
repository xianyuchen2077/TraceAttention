# TraceAttention 服务与页面

Electron 主进程按业务划分本地服务。启动入口在 `backend/services/system/api/main.js`，由运行参数决定打开学习桌宠还是经典助手。学习模式使用 `host.cjs` 装配窗口、生命周期和各服务的依赖。

| 服务 | 职责 |
| --- | --- |
| learning | 任务、轮次、案例、书签、回顾的状态迁移，以及学习窗口的 IPC 路由 |
| focus | Windows 前台采样、分类、连续时长及冷却判断。采样脚本是该服务的内部实现 |
| assistant | 学习 AI 消息、输入输出校验、提示构造、模型请求、设置与密钥，以及经典助手的模型与 MCP 接口 |
| proxy | 本地代理接口与密钥选择 |
| classic | 经典宠物、聊天及设置窗口，含原有 IPC 及隔离桥 |
| system | 启动、窗口系统、进程生命周期、基础配置及 electron-store 适配器 |

学习面板的 AI 请求经过沙箱 preload，进入 assistant 的路由注册器。注册器依据发送窗口授权，构造对应消息并调用其 `plan`。回顾请求在主进程重新取得当前任务和有效证据。IPC 通道名称是已有调用契约，定义在各消息类。普通学习操作由 LearningRoutes 交给学习引擎执行，状态快照与写入顺序由引擎统一管理。

持久化沿用已有的 electron-store、设置文件及 Electron 密钥加密机制。学习配置和数据沿用原配置目录与键名。服务端公开 API 与存储方法供其他服务调用，utils 下的实现仅在所属服务使用。

`frontend/pages` 下每个窗口拥有自己的页面、样式与脚本。学习面板的案例、操作系统材料与 AI 辅助区域分别位于 `study-panel/sections`。面板的本地编辑状态在 `objects/PanelState.js`，可持久保存的学习数据通过隔离桥从主进程读取。两个学习窗口复用 `frontend/components/art.js` 绘制桌宠。教材 PDF、分页图与目录在学习面板的 materials 中，随离线应用打包。

学习引擎保留一个公共入口，以便依次处理同一轮的状态迁移、存储写入和窗口通知。系统启动与经典窗口管理也保留模块入口，因为它们负责 Electron 进程和窗口生命周期。独立执行的学习 AI 请求使用单操作 Message 文件，沿用原 IPC 通道名。

顶层 `backend/` 包含主进程服务与配置；`frontend/` 包含页面、消息、组件与静态资源。根目录保留统一的 Electron 启动、依赖、打包配置及测试。preload 归后端传输边界管理，通过隔离桥为前端提供能力。
