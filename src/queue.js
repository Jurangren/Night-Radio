// Queue edits are validated on a copy. A bad DJ response can never partly edit the live queue.
class QueueError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function planQueue(current, pending, actions = [], requests = [], placement = 'next') {
  if (!Array.isArray(actions) || actions.length > 20 || !['next','append','now'].includes(placement)) {
    throw new QueueError('无法识别这次排歌操作');
  }
  const queue = pending.slice();
  const locate = id => {
    const index = queue.findIndex(song => song.id === String(id));
    if (index < 0) throw new QueueError('这首歌已不在待播队列，请重新选择', 409);
    return index;
  };
  let immediate = false;
  for (const [i, action] of actions.entries()) {
    if (!action || typeof action !== 'object') throw new QueueError('无效的队列指令');
    const { type, id, otherId, position } = action;
    if (type === 'now' || type === 'skip') {
      if (i !== actions.length-1 || requests.length) throw new QueueError('立即切歌必须作为最后一项独立操作');
      immediate = true;
    }
    switch (type) {
      case 'skip': break;
      case 'next': case 'now': case 'move': {
        const target = type === 'move' ? Number(position) : 1;
        if (!Number.isInteger(target) || target < 1 || target > queue.length) throw new QueueError('目标位置超出队列范围');
        const [item] = queue.splice(locate(id), 1);
        queue.splice(target-1, 0, item);
        break;
      }
      case 'swap': {
        const a = locate(id), b = locate(otherId);
        [queue[a],queue[b]] = [queue[b],queue[a]];
        break;
      }
      case 'remove': queue.splice(locate(id), 1); break;
      case 'shuffle':
        for (let j=queue.length-1; j>0; j--) {
          const k = Math.floor(Math.random()*(j+1));
          [queue[k],queue[j]] = [queue[j],queue[k]];
        }
        break;
      default: throw new QueueError('不支持该电台操作');
    }
  }
  const unique = new Map();
  for (const song of requests) {
    if (!song?.name || !song.id || song.id === current?.id) continue;
    const index = queue.findIndex(item => item.id === song.id);
    if (index >= 0 && placement === 'append') continue;
    unique.set(song.id, index < 0 ? song : queue.splice(index,1)[0]);
  }
  const items = [...unique.values()];
  if (placement === 'now') {
    if (!items.length) throw new QueueError('没有可立即播放的新歌曲');
    immediate = true;
  }
  if (placement === 'append') queue.push(...items);
  else queue.unshift(...items);
  if (immediate && !queue.length) throw new QueueError('待播列表为空，请先点歌');
  return { queue, immediate, items };
}

module.exports = { planQueue, QueueError };
