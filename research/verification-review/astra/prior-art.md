# What existing research changes about this design

These are design constraints drawn from primary papers, first-party documentation and case studies. They do not establish a productivity gain for Taut. The experiments in this directory are local to Taut.

## Separate levels of effort from language syntax

The [SPARK practice guide, §8](https://docs.adacore.com/spark2014-docs/html/ug/en/usage_scenarios.html) treats absence of runtime errors, key integrity properties and comprehensive functional proof as increasingly selective targets. This is the strongest case **for** keeping graded assurance in a project. It also explains why forcing a widget author to choose one level for everything in a file loses information. The reporting vocabulary can survive independently of mandatory source headers.

[Elm's custom types](https://guide.elm-lang.org/types/custom_types.html) and [Rust's state-pattern example](https://doc.rust-lang.org/book/ch18-03-oo-design-patterns.html) give two ways to put distinctions into representation and permitted transitions. A single variant can hold the exact data appropriate for a phase. Separate state types can restrict available actions. Neither by itself says which saved attempt a recovered state holds. This suggests different treatments for UI messages, which can be separated structurally, and identity preservation, which relates two values.

## Infer facts that have a mechanical source

[Cousot and Cousot's abstract interpretation framework](https://cs.nyu.edu/~pcousot/COUSOTpapers/POPL77.shtml) supports deriving over-approximations of reachable states. [Liquid Types](https://patrickrondon.com/research/papers/liquid-types-pldi08.pdf) combines inference with a restricted vocabulary of predicates. Its array-safety application is directly relevant to deriving index bounds. A vocabulary that tracks only ranges cannot express which tab comes next. Branch-sensitive relations matter. Taut could derive candidates from guards and existing invariants, then require a checked proof. Expose loss of precision as a remaining obligation.

[F*'s treatment of pure effects](https://fstar-lang.org/tutorial/book/part4/part4_pure.html) connects computed weakest preconditions and programmer-facing contracts. [Why3's verification-condition generator](https://why3.org/doc/vcgen.html) illustrates how strongest-postcondition handling can limit duplicated continuations after branches. These techniques matter for the cost of path expansion. They offer no basis for assuming the programmer wanted a particular tax rule.

[Synquid's refinement-type synthesis](https://arxiv.org/abs/1510.08419) makes a stronger possibility concrete. A sufficiently informative type can guide construction of an implementation. Where a type already singles out the result, deriving code may be attractive. For two valid policies such as cycling or stopping, the missing information has to enter somewhere. Synthesizing both the policy and a conforming body from one guess leaves the original uncertainty.

## Compare edits directly

[SymDiff](https://www.microsoft.com/en-us/research/project/symdiff-differential-program-verifier/) asks relational questions about two programs. That is the closest precedent for the proposed review pass. A reliable equivalence result can discharge an unchanged-behavior review even when the published postcondition is partial. A changed output gives an example a reviewer can judge. The program pair itself is the artifact under review.

[Alive2](https://users.cs.utah.edu/~regehr/alive2-pldi21.pdf) demonstrates translation validation with explicit limits on the analyzed programs. Its treatment of LLVM is different from Taut's checked arithmetic and declared failures. The transferable lesson is to state exactly which behaviors and bounds the comparison covers. Never promote a bounded search or missing witness to unrestricted equivalence. [Kani's proof harnesses](https://model-checking.github.io/kani/getting-started.html) suggest how to present symbolic checks in a familiar test form. If the harness restricts count to 1,000, display that restriction.

## Budget for proof maintenance

[Dafny's verification optimization guide](https://dafny.org/dafny/VerificationOptimization/VerificationOptimization) describes the sensitivity of solver work to available facts and how to isolate assertions. [The Verus SOSP paper](https://www.microsoft.com/en-us/research/uploads/prod/2024/09/Verus.pdf) describes the IronKV delegation map and how proofs compose reasoning fragments. Together they argue against inlining an entire changed program by default. Use paired summaries for established components, split obligations, and provide a deterministic fallback to review. A change to an irrelevant helper should not force the author to learn solver tuning.

[Green and Petre](https://web.engr.oregonstate.edu/~burnett/CS589and584/CS589-papers/CogDimsPaper.pdf) describe the effort required to change a representation and the visibility of its dependencies. This is why the payment experiment counts the caller. It also argues for charging generated configuration and proof exceptions to the design when someone must understand or maintain them. Character count is only a proxy. Fewer characters can hide a costlier dependency.

## Independent checks and AI authorship

[QuickCheck](https://www.cs.tufts.edu/comp/150FP/archive/john-hughes/quick.pdf) gives a concise alternative to many example tests. The right baseline includes one property over generated inputs or finite enumeration. A loop caught every tab defect inside the exercised range. A proof adds coverage outside the range and can avoid a maintained generator. The loop can also exercise emitted code.

[Just et al.](https://homes.cs.washington.edu/~rjust/publ/mutants_real_faults_fse_2014.pdf) found a relationship between real-fault and mutant detection and describe limits of that substitution. Use mutation to discriminate between proposals. Include actual breakage and correlated changes. Here an implementation-only score missed a faulty rule, and browser execution exposed an existing integration bug.

[SpecGen](https://arxiv.org/abs/2401.08807) uses model generation, mutation and verifier feedback to find verifiable specifications. That search objective creates a concrete risk for Taut when only the implementation supplies intent. [Research on generating annotations with test oracles](https://arxiv.org/abs/2601.12845) uses assertions as an external constraint. [DafnyCOMP](https://arxiv.org/abs/2509.23061) reports difficulty when moving from single functions to synthetic compositions. These are useful hypotheses for the adapter experiment and the proposed blinded trial. None establishes the behavior of a specific agent in this repo.

## The strongest competing proposal

Keep all existing source levels and use a compact named law everywhere a serious property matters. This needs little compiler work, keeps interfaces inspectable, and handles first implementations. The modulo experiment shows it can work well. Its weakness is approval of a harmless change to a partially specified public function. The proposed comparison pass earns its maintenance cost only if it resolves enough such cases without losing real distinctions. If that pilot fails, improve diagnostics, templates and boundary tests first.
