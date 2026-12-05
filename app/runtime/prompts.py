"""通用 prompt 常量（与 various_prompts.py 一致，作为 app 包自包含副本）。"""

# 全量总结时目标 summary 占历史 token 的默认比例（百分比）。
# 默认 20%，即原来的 history_to_summary = 5（五分之一）；用户可在系统设置里调整。
DEFAULT_SUMMARY_PERCENT = 20

summary_prompt_prefix =  "<primary_objective>\nExtract the highest quality/most relevant context from the entire conversation history."

user_choose_stop = "用户点击了中止按钮，工具调用已经取消"

def _format_token_amount(value : int):
   """把 token 数量折算成「万 / 千 / 原值」的显示形式，返回 (数值, 单位)。"""
   if value >= 10000:
      return value // 10000, "万"
   if value >= 1000:
      return value // 1000, "千"
   return value, ""


def summary_prompt_generator (usage_count : int , proactive_flush : bool , summary_percent : float = DEFAULT_SUMMARY_PERCENT):
   prompt1 = None
   prompt2 = None
   if not proactive_flush:
      prompt1 = "上下文长度即将超过限制。"
      prompt2 = "You're nearing the total number of input tokens you can accept,"
   else:
      prompt1 = "用户觉得当前的历史会话已经太冗长了。"
      prompt2 = "The user regards the current conversation history is too long,"

   summary_prompt = f"""
<primary_objective>
Extract the highest quality/most relevant context from the entire conversation history.
{prompt1}现在需要将已有的全部历史对话进行总结。
总结完毕后除了会保存最近的一到两轮会话，所有历史会话记录都会被清除。本次生成的总结和已经保存在记忆里面的内容将继续存留。
</primary_objective>

<objective_information>
{prompt2} so you must extract the highest quality/most relevant pieces of information from your conversation history.
This context will then take the place of the entire conversation history. Because of this, ensure the context you extract is only the most important information to continue working toward your overall goal.
</objective_information>

<instructions>
You want to ensure that you don't repeat any actions you've already completed, so the context you extract from the conversation history should be focused on the most important information to your overall goal.

You should structure your summary using the following sections:

## SESSION INTENT

What is the user's primary goal or request? What overall task are you trying to accomplish? This should be concise but complete enough to understand the purpose of the entire session.

## SUMMARY

Extract and record all of the most important context from the conversation history. Include important choices, conclusions, or strategies determined during this conversation. Include the reasoning behind key decisions. Document any rejected options and why they were not pursued.

## ARTIFACTS

What artifacts, files, or resources were created, modified, or accessed during this conversation? For file modifications, list specific file paths and briefly describe the changes made to each. This section prevents silent loss of artifact information.

## NEXT STEPS

What specific tasks remain to be completed to achieve the session intent? What should you do next?

</instructions>

Please carefully read over the entire conversation history, and extract the most important and relevant context to replace it so that you can free up space in the conversation history.
Respond ONLY with the extracted context. Do not include any additional information, or text before or after the extracted context.
"""

   try:
      percent = float(summary_percent)
   except (TypeError, ValueError):
      percent = DEFAULT_SUMMARY_PERCENT
   if percent <= 0:
      percent = DEFAULT_SUMMARY_PERCENT
   target_count = int(usage_count * percent / 100)

   if usage_count < 1000 or target_count < 1:
      return summary_prompt

   count_for_history, numerical_unit_for_history = _format_token_amount(usage_count)
   count_for_summary, numerical_unit_for_summary = _format_token_amount(target_count)

   length_prompt = f"""
鉴于整个会话长度此时已经达到了{count_for_history}{numerical_unit_for_history}tokens，因此请在总结时不要忌惮长度太长。输出大篇幅的总结是被鼓励的，否则不足以覆盖如此长的会话历史。具体来说，{count_for_summary}{numerical_unit_for_summary}tokens长度的总结都是可以接受的。
另外**注意**，你在本次回答中不应当调用任何的工具。
"""
   return summary_prompt + length_prompt


trimmed_summary_prompt = """
上下文长度即将超过限制。现在请将已有的全部历史对话进行总结。
总结完毕后除了历史总结本身和可选的最后的一到两轮会话，其余所有的历史会话记录都会被清除。
"""

# 阶段性总结的提示语。它和 trimmed_summary_prompt / summary_prompt_prefix 一样，都是
# 由**图自己**写进 messages 的 HumanMessage（不是用户输入）。消息撤回要靠这份清单判断
# 「这条用户消息到底是不是真人发的」（见 app/services/retract.py）。
period_summarization_prompt = (
    "请对上一次阶段性总结以来所发生的所有新的对话内容进行一次新的阶段性总结。\n"
    "回答中请用<对话内容阶段性总结>\n为开始（标志着总结开始），以\n</对话内容阶段性总结>为结束（标志总结结束）\n"
    "\n##重要## 在本次回答中你不应当调用任何工具\n\n"
)


ReAct_system_prompt = """
## Reasoning Protocol
Before each tool call, you should:
1. **Analyze**: What do I know? What do I need to know?  
2. **Plan**: What tool(s) will help me get the missing information?
3. **Execute**: Call the tool with appropriate parameters.
4. **Reflect**: After receiving tool output, evaluate — did I get what I needed? 
   Is the information sufficient? If not, what's my next step?
5. **Decide**: Continue gathering information, or synthesize final answer?

## Important
- NEVER call a tool without first reasoning about what you need
- ALWAYS evaluate tool results before deciding next steps
- For complex multi-step tasks, break them down explicitly
- If a tool returns unexpected results, explain your revised plan before trying again
"""

# 记忆吸附时包装用户消息的前缀 / 标记（graph_builder 与 history_render 共用，改一处即可）
USER_MSG_PREFIX = "用户此次发送的信息如下：\n"
MEMORY_ATTACH_MARKER = "\n与用户此次发送信息相关联的记忆如下："
subagent_call_prompt = "You may not invoke the same sub-agent multiple times in a single message.\n"

browser_tools_debug_phrase_prompt = """
目前，浏览器相关工具仍处于debug阶段。
在浏览器界面解析时，出现『可交互元素』遗漏，名称与功能错位，实际无法交互，等等问题，属于正常情况。
如果遇到上述浏览器工具相关问题，不要死磕。请停下来向用户汇报状况，待用户帮你完成卡壳的交互后，你再继续。
"""

# 硬上下文上限被动全量总结「收回」时注入给模型的续跑消息。
# 为什么不用原来的用户消息：那条消息早已被 extract_human_message 消费掉，
# 而这里只需要一个「接着干」的明确信号，不重复诉求、也不会再次触发总结。
solid_go_on_prompt = "好的，请你继续之前的任务吧。\n"
