from setuptools import setup, Extension
from Cython.Build import cythonize
import os

# Get the directory where setup.py is located
setup_dir = os.path.dirname(os.path.abspath(__file__))

# Build paths relative to setup.py
script_dir = os.path.join(setup_dir, "scripts")

extensions = [
    Extension(
        "scripts.process_stakes",  # Module path
        [os.path.join(script_dir, "process_stakes.pyx")],
        language="c++",
        extra_compile_args=["-std=c++11", "-O3"],
    )
]

setup(
    packages=["scripts"],
    package_dir={"scripts": script_dir},
    ext_modules=cythonize(
        extensions,
        build_dir=script_dir,
        compiler_directives={
            "language_level": "3",
            "boundscheck": False,
            "wraparound": False,
        },
    ),
)
# build with `python setup.py build_ext --inplace`
