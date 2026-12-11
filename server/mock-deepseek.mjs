// Implements the small part of the SDK used by the assistant for local demos.
export function mockDeepSeekClient(model) {
  return {
    models: { list: async () => ({ data: [{ id: model }] }) },
    chat: {
      completions: {
        async create(request) {
          const { question, locale, history, context } = JSON.parse(request.messages[1].content);
          const chinese = /\p{Script=Han}/u.test(question) ||
            (/^[\p{N}\p{P}\s]+$/u.test(question) && locale?.startsWith('zh'));
          const content = request.response_format
            ? JSON.stringify(plan(question, history))
            : reply(context, chinese);
          return { choices: [{ message: { content }, finish_reason: 'stop' }] };
        }
      }
    }
  };
}

function plan(question, history) {
  const recent = history.at(-1)?.question ?? '';
  const text = question.length < 16 ? question + ' ' + recent : question;
  const topics = [];
  if (/price|cost|how much|价格|多少钱/i.test(text)) topics.push('pricing');
  if (/stock|size|available|库存|尺码/i.test(text)) topics.push('stock');
  if (/bag|favourit|account|order|track|购物袋|订单|收藏/i.test(text)) topics.push('account');
  if (/order|ship|delivery|return|运费|退货|配送/i.test(text)) topics.push('delivery');
  if (/payment|checkout|pay by|支付|付款/i.test(text)) topics.push('payments');
  if (/enquir|询价/i.test(text)) topics.push('enquiries');
  const aliases = { 阿森纳: 'Arsenal', 巴塞罗那: 'Barcelona', 皇马: 'Real Madrid', 亚马尔: 'Yamal' };
  const product = text.match(/Arsenal|Barcelona|Real Madrid|Yamal|F50|阿森纳|巴塞罗那|皇马|亚马尔/i)?.[0];
  const season = text.match(/202[56][/-]2[67]/)?.[0];
  const category = /training|训练/i.test(text) ? 'Training wear'
    : /boots?|球鞋/i.test(text) ? 'Football boots'
      : /kit|shirt|球衣/i.test(text) ? 'Football kits' : null;
  const search = [aliases[product] ?? product, season].filter(Boolean).join(' ');
  return { topics, category, queries: search ? [search] : [] };
}

function reply(context, chinese) {
  if (context.products?.length) {
    const rows = context.products.map(product => product.name + (
      typeof product.priceUsd === 'number' ? ' (USD ' + product.priceUsd + ')' : ''
    ));
    const priceNote = context.policies.pricing
      ? (chinese ? '\n价格仅供参考。' : '\n' + context.policies.pricing) : '';
    return (chinese ? '目录示例：\n' : 'Catalogue examples:\n') + rows.join('\n') + priceNote;
  }
  if (chinese) {
    return '目前没有足够的信息确认。你想了解哪个俱乐部、赛季或鞋款？';
  }
  const policies = Object.values(context.policies);
  if (policies.length) return policies.join('\n');
  return 'I don’t have enough information to confirm that. Which club, season or boot model are you asking about?';
}
