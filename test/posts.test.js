import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import mongoose from 'mongoose';
import app from '../src/app.js';
import Post from '../src/models/post.model.js';

test('CRUD over HTTP using only temporary in-memory posts', async (t) => {
    const posts = new Map();
    const id = '507f1f77bcf86cd799439011';
    const validate = async (fields) => {
        const post = new Post(fields);
        await post.validate();
        return { title: post.title, content: post.content };
    };

    t.mock.method(Post, 'create', async (fields) => {
        const item = { _id: id, ...await validate(fields) };
        posts.set(id, item);
        return item;
    });
    t.mock.method(Post, 'find', () => ({ sort: async () => [...posts.values()] }));
    t.mock.method(Post, 'findById', async (key) => posts.get(key) ?? null);
    t.mock.method(Post, 'findByIdAndUpdate', async (key, changes, options) => {
        assert.equal(options.runValidators, true);
        const original = posts.get(key);
        if (!original) return null;
        const item = { _id: key, ...await validate({ ...original, ...changes }) };
        posts.set(key, item);
        return item;
    });
    t.mock.method(Post, 'findByIdAndDelete', async (key) => {
        const item = posts.get(key) ?? null;
        if (item) posts.delete(key);
        return item;
    });

    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const call = async (path, method = 'GET', body) => {
        const options = body === undefined
            ? { method }
            : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
        return await fetch(base + path, options);
    };

    await t.test('health check responds without a database connection', async () => {
        assert.equal((await call('/')).status, 200);
        assert.equal(mongoose.connection.readyState, 0);
    });

    await t.test('create a post and read it from the list and by ID', async () => {
        let res = await call('/api/posts', 'POST', { title: 'Demo post', content: 'First draft' });
        assert.equal(res.status, 201);
        assert.equal((await res.json())._id, id);
        res = await call('/api/posts');
        assert.equal(res.status, 200);
        assert.equal((await res.json())[0].title, 'Demo post');
        res = await call('/api/posts/' + id);
        assert.equal(res.status, 200);
        assert.equal((await res.json()).content, 'First draft');
    });

    await t.test('update only the supplied post field', async () => {
        const res = await call('/api/posts/' + id, 'PUT', { title: 'Updated title' });
        assert.equal(res.status, 200);
        const post = await res.json();
        assert.equal(post.title, 'Updated title');
        assert.equal(post.content, 'First draft');
    });

    await t.test('missing body and blank title get useful validation messages', async () => {
        let res = await call('/api/posts', 'POST');
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { message: 'Title and content are required' });
        res = await call('/api/posts/' + id, 'PUT');
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { message: 'Please provide title or content to update' });
        res = await call('/api/posts/' + id, 'PUT', { title: '   ' });
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { message: 'Title must be a non-empty string' });
        assert.equal(posts.get(id).title, 'Updated title');
    });

    await t.test('delete the demo post, then confirm it no longer exists', async () => {
        assert.equal((await call('/api/posts/' + id, 'DELETE')).status, 200);
        assert.equal((await call('/api/posts/' + id)).status, 404);
        assert.equal(posts.size, 0);
    });
});
