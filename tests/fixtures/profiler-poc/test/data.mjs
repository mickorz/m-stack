// 模拟 Agent Profiler 的 span 数据生成器
// 一次 Agent 运行包含三类区间：模型请求、工具调用、等待回调

const KIND_NAMES = ['模型请求', '工具调用', '等待回调'];
const KIND_COLORS = {
  模型请求: '#3b82f6',
  工具调用: '#10b981',
  等待回调: '#f59e0b',
};

// 生成单次运行的区间列表（串行时间线：每个区间结束时间接下一个开始时间）
// n 条 span，均分到 agentCount 个 Agent 分组
export function generateSpans(n, agentCount = 4, opts = {}) {
  const spans = [];
  let t = 0;
  let seq = 0;
  const perAgent = Math.ceil(n / agentCount);
  for (let agentIndex = 0; agentIndex < agentCount; agentIndex++) {
    const agentId = `agent-${agentIndex + 1}`;
    let localTime = 0;
    for (let i = 0; i < perAgent && spans.length < n; i++) {
      const kind = KIND_NAMES[i % KIND_NAMES.length];
      const duration = 20 + Math.floor(Math.random() * 200);
      const running = opts.runningLast && spans.length === n - 1;
      spans.push({
        id: `span-${seq++}`,
        name: `${kind} #${i + 1}`,
        startTime: localTime,
        // running 时不给 endTime，模拟运行中区间
        endTime: running ? undefined : localTime + duration,
        color: KIND_COLORS[kind],
        groupId: agentId,
      });
      localTime += duration + 5;
    }
  }
  return spans;
}

// 根据 span 列表推导分组定义
export function groupsFromSpans(spans) {
  const ids = [...new Set(spans.map((s) => s.groupId))];
  return ids.map((id) => ({ id, name: id }));
}
