# Why I want to build Taut

*Draft for discussion*

I can ask an AI agent to change a few lines of billing logic and get back pages of code and tests. It takes the agent seconds to write them. It can take me an afternoon to decide whether I trust the change.

Some of those tests protect important decisions. Others repeat each other or lock in details I’d like to be free to change. And the agent can make the same mistake twice. It can round tax on each line of an invoice, then calculate every expected answer the same way. The whole suite can pass while the customer pays the wrong amount.

That’s why I want to build Taut. **I want the important decisions to be easy for a person to find and hard for an agent to break.**

## What I’d design differently today

Most languages we use today were designed around a person writing every line. They have years of existing software to keep working, which makes some design choices hard to revisit. I want to explore what a language would look like if we designed it around an agent doing much of the writing and a person taking responsibility for what ships.

An agent can write a thousand lines in the time it takes me to read a handful. I still want to see what a function accepts, what it promises, how it can fail, and what it can change.

## Less is more

**I want a small amount of readable Taut code to express more behavior and enforce more guarantees.** Every line we ask someone to read and maintain should earn its place.

If a payment amount must be a positive number of whole cents, I want to say that once. The same declaration should guide the form, validate the API request, and let the compiler check every call to the payment service. If we change the minimum, I want one rule to edit.

I’d gladly keep a few extra words like `round: HalfEven` when they tell me what the customer will pay. The repetition around that decision is what I want the language and its libraries to remove.

## Code I can read like prose

When I open the code that calculates an invoice, I want to read it in the same order someone would explain it to me. Add up the items. Calculate tax on the subtotal, rounding ties to even. Add the tax to the subtotal.

With two small helpers from our billing application, the whole calculation can read like this.

```taut
let subtotal = Invoice.subtotal(items: items)
let tax = Tax.calculate(on: subtotal, rate: tax_rate, round: HalfEven)
subtotal + tax
```

Even if I’ve never opened either helper, I can see that we apply tax once to the subtotal. That matters. At a 10% tax rate, two five-cent items come to eleven cents. Round each line separately with the same rounding rule and the customer pays ten cents.

That’s the standard I want for the language and every library we ship with it. Good names, meaningful argument labels, and a predictable order of operations should do most of the explaining.

If a function expects cents, passing it dollars should be a compile-time error. If an amount comes from an API, the application should have to validate it before using it. Where the compiler can prove a rule for every allowed input, I want to retire tests that merely sample it. I’d keep the example from the accountant that tells us to round tax once on the subtotal. Even a perfect proof can establish the wrong rule.

## Batteries included

Effect is a big inspiration for Taut. What I want to borrow most is the idea that the pieces you need to build a production application should be designed to work together.

Take something as ordinary as calling another service. I want to set a deadline, validate the response, handle the ways the call can fail, and cancel the work if the caller goes away. I want the whole operation to show up in a trace, and I want to be able to test a timeout without sitting around waiting for one.

I want that experience out of the box, with the same conventions across HTTP, data validation, configuration, logging, concurrency, resource management, and testing. An agent that learns how to handle a failure in one library should already know how to handle it in the next.

We get to design the language, compiler, and standard library together. That gives us room to make these capabilities feel like ordinary code. I should be able to use one small part of the library in an existing project, bring my own database client, or replace a built-in component without reorganizing the rest of my application.

## One request, as many iterations as it takes

I want to describe a feature once and get back a change I can confidently ship. I shouldn’t have to remember to ask for input validation, error handling, and all the other things I’d expect from production software every time I prompt an agent.

Behind the scenes, the agent might compile, run, and revise the code dozens of times. Every delay in that cycle gets multiplied. When the agent changes one function, I want the tools to figure out which work needs repeating, run those checks immediately, and point straight to the rule that still fails. The agent should be able to look up the relevant library call and a working example without loading an entire manual into context.

If the agent missed a payment failure that our policy already covers, it should fix the omission itself. If nobody has decided whether that failure cancels the order or leaves it open, that’s a question worth bringing back to me.

## The applications I want to build

I want Taut to be useful anywhere I’d reach for TypeScript today, from one module in an existing project to a backend or a full-stack application. I want stricter types, readable code, and access to the JavaScript libraries people already rely on.

Bindings should let us express constraints that a framework might otherwise leave to convention. A checkout button should be able to request payment. Only a validated response from the server should be able to mark the order as paid. I want that rule to hold whether the interface is built with React, Solid, or whatever comes next.

**The standard library can be large. The JavaScript we ship should be as small as the job allows.** If I use Taut to calculate an invoice in the browser, the customer should never download a scheduler, an HTTP client, or a tracing system just because they come with the language.

I want the generated JavaScript to compete with the best hand-tuned code offering the same guarantees. In the browser, I care about download size, startup, and how quickly the interface responds. On the server, I care about latency, memory use, and throughput. I want us to measure those costs alongside the time it takes an agent to make a change and a person to understand it.

I’ll know we’re getting somewhere when I can ask an agent to replace the entire checkout experience and tell, in a few minutes, whether it also changed what the customer pays.
