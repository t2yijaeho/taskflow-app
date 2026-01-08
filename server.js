import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

// Load widget HTML
const widgetHtml = readFileSync('public/taskflow-widget.html', 'utf8');

// In-memory task storage (use a database in production)
let tasks = [];
let nextId = 1;

// Tool input schemas
const addTaskSchema = {
  title: z.string().min(1).describe('The task title'),
  priority: z.enum(['low', 'medium', 'high']).optional().describe('Task priority level'),
  assignee: z.string().optional().describe('Person assigned to the task'),
  dueDate: z.string().optional().describe('Due date in YYYY-MM-DD format')
};

const completeTaskSchema = {
  id: z.string().min(1).describe('The task ID to mark complete')
};

const listTasksSchema = {
  filter: z.enum(['all', 'pending', 'completed']).optional().describe('Filter tasks by status')
};

// Helper to return structured response
const respondWithTasks = (message, filteredTasks = tasks) => ({
  content: message ? [{ type: 'text', text: message }] : [],
  structuredContent: { tasks: filteredTasks }
});

// Create MCP server instance
function createTaskFlowServer() {
  const server = new McpServer({
    name: 'taskflow',
    version: '1.0.0'
  });

  // Register the widget as a resource
  server.registerResource(
    'taskflow-widget',
    'ui://widget/taskflow.html',
    { description: 'TaskFlow interactive widget' },
    async () => ({
      contents: [{
        uri: 'ui://widget/taskflow.html',
        mimeType: 'text/html+skybridge',
        text: widgetHtml,
        _meta: {
          'openai/widgetPrefersBorder': true,
          'openai/widgetTitle': 'TaskFlow'
        }
      }]
    })
  );

  // Tool: Add a new task
  server.registerTool(
    'add_task',
    {
      title: 'Add Task',
      description: 'Creates a new task with optional priority, assignee, and due date.',
      inputSchema: addTaskSchema,
      _meta: {
        'openai/outputTemplate': 'ui://widget/taskflow.html',
        'openai/toolInvocation/invoking': 'Adding task...',
        'openai/toolInvocation/invoked': 'Task added',
        'openai/componentInitiatedToolCall': true
      }
    },
    async (args) => {
      const task = {
        id: `task-${nextId++}`,
        title: args.title?.trim() || 'Untitled',
        priority: args.priority || 'medium',
        assignee: args.assignee || null,
        dueDate: args.dueDate || null,
        completed: false,
        createdAt: new Date().toISOString()
      };
      tasks.push(task);
      return respondWithTasks(`Added task: "${task.title}"`);
    }
  );

  // Tool: Complete a task
  server.registerTool(
    'complete_task',
    {
      title: 'Complete Task',
      description: 'Marks a task as completed by its ID.',
      inputSchema: completeTaskSchema,
      _meta: {
        'openai/outputTemplate': 'ui://widget/taskflow.html',
        'openai/toolInvocation/invoking': 'Completing task...',
        'openai/toolInvocation/invoked': 'Task completed',
        'openai/componentInitiatedToolCall': true
      }
    },
    async (args) => {
      const task = tasks.find(t => t.id === args.id);
      if (!task) {
        return respondWithTasks(`Task not found: ${args.id}`);
      }
      task.completed = true;
      return respondWithTasks(`Completed: "${task.title}"`);
    }
  );

  // Tool: List tasks
  server.registerTool(
    'list_tasks',
    {
      title: 'List Tasks',
      description: 'Shows all tasks, optionally filtered by status.',
      inputSchema: listTasksSchema,
      _meta: {
        'openai/outputTemplate': 'ui://widget/taskflow.html',
        'openai/toolInvocation/invoking': 'Loading tasks...',
        'openai/toolInvocation/invoked': 'Tasks loaded'
      }
    },
    async (args) => {
      let filtered = tasks;
      if (args.filter === 'pending') {
        filtered = tasks.filter(t => !t.completed);
      } else if (args.filter === 'completed') {
        filtered = tasks.filter(t => t.completed);
      }
      
      const count = filtered.length;
      const pendingCount = filtered.filter(t => !t.completed).length;
      return respondWithTasks(
        `Found ${count} task(s), ${pendingCount} pending.`,
        filtered
      );
    }
  );

  return server;
}

// HTTP Server Setup
const PORT = process.env.PORT || 8787;
const MCP_PATH = '/mcp';

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
      'Access-Control-Allow-Headers': 'content-type, mcp-session-id',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id'
    });
    res.end();
    return;
  }

  // Health check
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', app: 'TaskFlow MCP Server' }));
    return;
  }

  // MCP endpoint
  if (url.pathname === MCP_PATH && ['POST', 'GET', 'DELETE'].includes(req.method)) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');

    const server = createTaskFlowServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless mode
      enableJsonResponse: true
    });

    res.on('close', () => {
      transport.close();
      server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error('MCP error:', error);
      if (!res.headersSent) {
        res.writeHead(500).end('Internal Server Error');
      }
    }
    return;
  }

  res.writeHead(404).end('Not Found');
});

httpServer.listen(PORT, () => {
  console.log(`🚀 TaskFlow MCP Server running at http://localhost:${PORT}${MCP_PATH}`);
});