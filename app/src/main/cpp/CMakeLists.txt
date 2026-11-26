cmake_minimum_required(VERSION 3.22.1)
project(hunspell_editor LANGUAGES CXX)

# Источники Hunspell закреплённой версии готовит
# tools/prepare_hunspell_assets.sh (см. PROVENANCE.txt в assets/hunspell).
set(HUN ${CMAKE_CURRENT_SOURCE_DIR}/vendor/hunspell)
if(NOT EXISTS "${HUN}/hunspell.cxx")
    message(FATAL_ERROR "Нет исходников Hunspell. Запустите tools/prepare_hunspell_assets.sh перед сборкой.")
endif()

add_library(hunspell-core-editor STATIC
    ${HUN}/affentry.cxx
    ${HUN}/affixmgr.cxx
    ${HUN}/csutil.cxx
    ${HUN}/filemgr.cxx
    ${HUN}/hashmgr.cxx
    ${HUN}/hunspell.cxx
    ${HUN}/hunzip.cxx
    ${HUN}/phonet.cxx
    ${HUN}/replist.cxx
    ${HUN}/suggestmgr.cxx
)
target_include_directories(hunspell-core-editor PUBLIC ${HUN})
target_compile_definitions(hunspell-core-editor PRIVATE HUNSPELL_STATIC BUILDING_LIBHUNSPELL)
target_compile_options(hunspell-core-editor PRIVATE -Wno-deprecated-declarations)

add_library(hunspell-editor SHARED native_hunspell_editor.cpp)
target_include_directories(hunspell-editor PRIVATE ${HUN})
target_compile_definitions(hunspell-editor PRIVATE HUNSPELL_STATIC)
target_link_libraries(hunspell-editor PRIVATE hunspell-core-editor)
