# Openfront Movie Theater

A Next.js and Keystone cinema application under development. Customers can browse published screenings, select seats on a map or list, explore an illustrated view from a seat, and review a temporary hold. Staff can search seats and block or reopen them for a screening.

**Checkout stops at review.** There is no payment collection, confirmed booking, ticket issuance, receipt, or admission flow. The auditorium view is a geometric illustration, not a photograph.

This source snapshot is not a deployment. Standalone dependency compatibility, generated Keystone and Prisma artifacts, database migrations, and live workflows still need verification. See [the regression test notes](tests/README.md) for the offline suite.

## Third-party notices

The [seat desk stylesheet](features/dashboard/seat-operations/seat-desk.module.css) retains the Ingot UI notice. The following notice applies to code adapted from Keystone, not to the project as a whole.

```text
MIT License

Copyright (c) 2021 Thinkmill Labs Pty Ltd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
